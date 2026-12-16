import {
  applyGroupPayload,
  gameFromPayload,
  sheetFromPayload,
  sheetWithGames,
  UnknownPlayerError,
  type IdMap,
} from '@/application/sync/payloads';
import type { ChangeRecord } from '@/data/sync/syncApiTypes';
import type { EntityKey, PlayerLink, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import { createPlayer, type Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';

/** Lokale Daten, gegen die der Eingang arbeitet (keine Repositories). */
export interface LocalView {
  sheets: ReadonlyMap<string, GameSheet>;
  players: readonly Player[];
  /** Lokal eingetragene, noch nicht bestaetigte neue Spiele je Bogen (aus dem Ausgang). */
  pendingGames: ReadonlyMap<string, readonly Game[]>;
  /** Lokale Gruppe; `null` = nicht vorhanden, dann wird eine Gruppen-Aenderung nicht uebernommen. */
  group: SheetGroup | null;
}

export type PlayerQuestion =
  | {
      kind: 'newGroupPlayer';
      groupPlayerId: string;
      groupName: string;
      sameNameLocalId: string;
    }
  | {
      kind: 'mergedGroupPlayers';
      keptGroupId: string;
      droppedGroupId: string;
      localA: string;
      localB: string;
    };

export type Notice = {
  kind:
    | 'groupRenamed'
    | 'playerRenamedInGroup'
    | 'unknownPlayerCreated'
    | 'placeholderNameTaken'
    | 'recordSkipped'
    | 'changeRejected'
    | 'syncError'
    /** Beitritt: die bisherige lokale Fassung der Gruppe wurde als eigene Gruppe behalten. */
    | 'localCopyKept';
  text: string;
};

export interface RemoteResult {
  state: SharedGroupState;
  sheetsToSave: GameSheet[];
  sheetsToDelete: string[];
  group: SheetGroup | null;
  playersToCreate: Player[];
  /** Platzhalter-Spieler, die nachtraeglich den Gruppennamen bekommen (Ausnahme zu Entscheidung 1a). */
  playersToUpdate: Player[];
  notices: Notice[];
  question: PlayerQuestion | null;
}

/** Schluessel, die als Dictionary-Schluessel nie akzeptiert werden. */
export const FORBIDDEN_IDS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function payloadString(payload: unknown, key: string): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const v = (payload as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

function placeholderName(groupPlayerId: string): string {
  return `Unbekannt (${groupPlayerId.slice(0, 6)})`;
}

/**
 * Wendet Server-Aenderungen in `seq`-Reihenfolge an (rein, ohne Mutation der Eingaben).
 * Echo: Version <= bekannte Version. Eine offene Spielerfrage haelt den Rest in `pausedRecords`
 * an; `lastSeq` reicht dann nur bis vor den fragenden Eintrag. Ein fehlerhafter Eintrag
 * wird mit Notice uebersprungen und blockiert den Abgleich nie.
 */
export function applyRemote(
  state: SharedGroupState,
  records: ChangeRecord[],
  local: LocalView,
): RemoteResult {
  const versions: Record<EntityKey, number> = { ...state.versions };
  const links: Record<string, PlayerLink> = { ...state.playerLinks };
  const gameOrder: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(state.gameOrder)) {
    if (!FORBIDDEN_IDS.has(k)) gameOrder[k] = [...v];
  }

  const sheets = new Map(local.sheets);
  const touched = new Set<string>();
  const sheetsToDelete: string[] = [];
  const playersToCreate: Player[] = [];
  const playersToUpdate: Player[] = [];
  const notices: Notice[] = [];
  let group: SheetGroup | null = null;
  let question: PlayerQuestion | null = null;

  const has = (o: object, k: string): boolean => Object.hasOwn(o, k);

  // Bekannte lokale Spiele je Bogen (fuer den Neuaufbau).
  const gamesBySheet = new Map<string, Map<string, Game>>();
  const gamesOf = (sheetId: string): Map<string, Game> => {
    let m = gamesBySheet.get(sheetId);
    if (m === undefined) {
      m = new Map();
      const s = local.sheets.get(sheetId);
      if (s !== undefined) for (const g of allGames(s)) m.set(g.id, g);
      gamesBySheet.set(sheetId, m);
    }
    return m;
  };

  const toLocal = (): IdMap => new Map(Object.entries(links).map(([g, l]) => [g, l.localPlayerId]));

  const allLocalPlayers = (): Player[] => [...local.players, ...playersToCreate];

  // Pausierte und neue Eintraege zusammen, nach seq, ohne Dubletten.
  const bySeq = new Map<number, ChangeRecord>();
  for (const r of state.pausedRecords) bySeq.set(r.seq, r);
  for (const r of records) bySeq.set(r.seq, r);
  const ordered = [...bySeq.values()].sort((a, b) => a.seq - b.seq);

  let lastSeq = state.lastSeq;
  let paused: ChangeRecord[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const rec = ordered[i]!;
    const key: EntityKey = `${rec.kind}:${rec.entityId}`;
    if (has(versions, key) && rec.version <= versions[key]!) {
      placeEcho(rec);
      lastSeq = Math.max(lastSeq, rec.seq);
      continue;
    }

    try {
      if (rec.kind === 'player') {
        const q = applyPlayer(rec);
        if (q !== null) {
          question = q;
          paused = ordered.slice(i);
          lastSeq = Math.max(state.lastSeq, rec.seq - 1);
          break;
        }
      } else if (rec.kind === 'group') {
        applyGroup(rec);
      } else if (rec.kind === 'sheet') {
        applySheet(rec);
      } else {
        applyGame(rec);
      }
      versions[key] = rec.version;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      notices.push({ kind: 'recordSkipped', text: `${rec.kind} ${rec.entityId}: ${why}` });
    }
    lastSeq = Math.max(lastSeq, rec.seq);
  }

  const sheetsToSave: GameSheet[] = [];
  for (const sheetId of touched) {
    const sheet = sheets.get(sheetId);
    if (sheet === undefined) continue;
    const known = gamesOf(sheetId);
    const order = has(gameOrder, sheetId) ? gameOrder[sheetId]! : [];
    const inOrder = new Set(order);
    const inOrderGames: Game[] = order.flatMap((id) => {
      const g = known.get(id);
      return g === undefined ? [] : [g];
    });
    const pending = (local.pendingGames.get(sheetId) ?? []).filter((g) => !inOrder.has(g.id));
    sheetsToSave.push({ ...sheetWithGames(sheet, [...inOrderGames, ...pending]), dirty: false });
  }

  return {
    state: {
      ...state,
      lastSeq,
      versions,
      playerLinks: links,
      gameOrder,
      pausedRecords: paused,
    },
    sheetsToSave,
    sheetsToDelete,
    group,
    playersToCreate,
    playersToUpdate,
    notices,
    question,
  };

  // --- Teilschritte (nutzen den obigen Arbeitszustand) ---

  function assertSafeId(id: string): void {
    if (FORBIDDEN_IDS.has(id)) throw new Error(`verbotene ID ${id}`);
  }

  /** Lokaler Spieler zu einer ID (auch gerade neu angelegte oder aktualisierte). */
  function localPlayer(id: string): Player | undefined {
    const updated = playersToUpdate.find((p) => p.id === id);
    return updated ?? allLocalPlayers().find((p) => p.id === id);
  }

  /** Legt fuer eine unbekannte Gruppen-Spieler-ID einen Platzhalter an und verknuepft ihn. */
  function createPlaceholder(groupPlayerId: string): void {
    assertSafeId(groupPlayerId);
    const name = placeholderName(groupPlayerId);
    const created = createPlayer({ playerName: name });
    playersToCreate.push(created);
    links[groupPlayerId] = { localPlayerId: created.id, groupName: name };
    notices.push({ kind: 'unknownPlayerCreated', text: name });
  }

  /** Fuehrt `fn` aus; unbekannte Spieler-IDs bekommen vorher Platzhalter (je ID hoechstens einmal). */
  function withPlaceholders<T>(fn: () => T): T {
    for (;;) {
      try {
        return fn();
      } catch (e) {
        if (!(e instanceof UnknownPlayerError) || has(links, e.groupPlayerId)) throw e;
        createPlaceholder(e.groupPlayerId);
      }
    }
  }

  /** Gibt eine Frage zurueck, wenn der Spieler-Eintrag nicht ohne Rueckfrage anwendbar ist. */
  function applyPlayer(rec: ChangeRecord): PlayerQuestion | null {
    assertSafeId(rec.entityId);
    if (rec.deleted) {
      const keptId = payloadString(rec.payload, 'mergedInto');
      if (keptId === null || !has(links, rec.entityId)) return null;
      assertSafeId(keptId);
      const dropped = links[rec.entityId]!;
      if (!has(links, keptId)) {
        links[keptId] = { localPlayerId: dropped.localPlayerId, groupName: dropped.groupName };
      } else if (links[keptId]!.localPlayerId !== dropped.localPlayerId) {
        return {
          kind: 'mergedGroupPlayers',
          keptGroupId: keptId,
          droppedGroupId: rec.entityId,
          localA: links[keptId]!.localPlayerId,
          localB: dropped.localPlayerId,
        };
      }
      // Die entfernte ID bleibt als Alias auf denselben lokalen Spieler (spaete Spiele mit alter ID).
      links[rec.entityId] = { ...dropped, aliasOf: keptId };
      return null;
    }
    const raw = payloadString(rec.payload, 'playerName');
    const name = raw === null ? '' : raw.trim();
    if (name === '') throw new Error('Spielername fehlt');
    if (has(links, rec.entityId)) {
      const link = links[rec.entityId]!;
      const lp = localPlayer(link.localPlayerId);
      const taken = allLocalPlayers().some(
        (p) => p.id !== link.localPlayerId && nameKey(p.playerName) === nameKey(name),
      );
      if (lp !== undefined && lp.playerName === placeholderName(rec.entityId) && taken) {
        // Name lokal schon vergeben: Platzhalter bleibt, nur der Gruppenname wird vermerkt.
        links[rec.entityId] = { ...link, groupName: name };
        notices.push({ kind: 'placeholderNameTaken', text: name });
      } else if (lp !== undefined && lp.playerName === placeholderName(rec.entityId)) {
        // Platzhalter bekommt den Gruppennamen (Ausnahme zu Entscheidung 1a).
        const renamed: Player = { ...lp, playerName: name };
        const k = playersToCreate.findIndex((p) => p.id === lp.id);
        if (k >= 0) playersToCreate[k] = renamed;
        else {
          const u = playersToUpdate.findIndex((p) => p.id === lp.id);
          if (u >= 0) playersToUpdate[u] = renamed;
          else playersToUpdate.push(renamed);
        }
        links[rec.entityId] = { ...link, groupName: name };
        notices.push({ kind: 'playerRenamedInGroup', text: `${link.groupName} -> ${name}` });
      } else if (link.groupName !== name) {
        notices.push({ kind: 'playerRenamedInGroup', text: `${link.groupName} -> ${name}` });
        links[rec.entityId] = { ...link, groupName: name };
      }
      return null;
    }
    const key = nameKey(name);
    const same = allLocalPlayers().find((p) => nameKey(p.playerName) === key);
    if (same !== undefined) {
      return {
        kind: 'newGroupPlayer',
        groupPlayerId: rec.entityId,
        groupName: name,
        sameNameLocalId: same.id,
      };
    }
    const created = createPlayer({ playerName: name });
    playersToCreate.push(created);
    links[rec.entityId] = { localPlayerId: created.id, groupName: name };
    return null;
  }

  function applyGroup(rec: ChangeRecord): void {
    const base = group ?? local.group;
    if (base === null || rec.deleted) return;
    const next = applyGroupPayload(base, rec.payload);
    if (next.name !== base.name) {
      notices.push({ kind: 'groupRenamed', text: `${base.name} -> ${next.name}` });
    }
    group = next;
  }

  function applySheet(rec: ChangeRecord): void {
    const id = rec.entityId;
    assertSafeId(id);
    const prev = sheets.get(id);
    if (prev !== undefined && prev.groupId !== state.groupId) {
      throw new Error('lokaler Bogen gehoert zu einer anderen Gruppe');
    }
    if (rec.deleted) {
      sheets.delete(id);
      touched.delete(id);
      delete gameOrder[id];
      gamesBySheet.delete(id);
      if (prev !== undefined && !sheetsToDelete.includes(id)) sheetsToDelete.push(id);
      return;
    }
    const sheet = withPlaceholders(() =>
      sheetFromPayload(id, state.groupId, rec.payload, toLocal(), []),
    );
    sheets.set(id, sheet);
    const i = sheetsToDelete.indexOf(id);
    if (i >= 0) sheetsToDelete.splice(i, 1);
    touched.add(id);
  }

  /**
   * Echo eines eigenen neuen Spiels (Ruling 32 (3)): es wird hier, in Server-Reihenfolge, in
   * gameOrder eingereiht; das lokale Spiel bleibt unveraendert. Sonst ignoriert.
   */
  function placeEcho(rec: ChangeRecord): void {
    if (rec.kind !== 'game' || rec.deleted || rec.sheetId === null) return;
    const sheetId = rec.sheetId;
    if (FORBIDDEN_IDS.has(sheetId) || FORBIDDEN_IDS.has(rec.entityId)) return;
    const sheet = sheets.get(sheetId);
    if (sheet === undefined || sheet.groupId !== state.groupId) return;
    if (!gamesOf(sheetId).has(rec.entityId)) return;
    const order = has(gameOrder, sheetId) ? gameOrder[sheetId]! : (gameOrder[sheetId] = []);
    if (order.includes(rec.entityId)) return;
    order.push(rec.entityId);
    touched.add(sheetId);
  }

  /** Wirft bei nicht anwendbarem Eintrag (Bogen lokal unbekannt, Ruling 10): wird als Notice gemeldet. */
  function applyGame(rec: ChangeRecord): void {
    const sheetId = rec.sheetId;
    if (sheetId === null) throw new Error('Bogen-ID fehlt');
    assertSafeId(sheetId);
    assertSafeId(rec.entityId);
    const sheet = sheets.get(sheetId);
    if (sheet === undefined) throw new Error('Bogen lokal unbekannt');
    if (sheet.groupId !== state.groupId) {
      throw new Error('lokaler Bogen gehoert zu einer anderen Gruppe');
    }
    const order = has(gameOrder, sheetId) ? gameOrder[sheetId]! : (gameOrder[sheetId] = []);
    if (rec.deleted) {
      gameOrder[sheetId] = order.filter((g) => g !== rec.entityId);
      gamesOf(sheetId).delete(rec.entityId);
    } else {
      const game = withPlaceholders(() => gameFromPayload(rec.entityId, rec.payload, toLocal()));
      gamesOf(sheetId).set(game.id, game);
      if (!order.includes(game.id)) order.push(game.id);
    }
    touched.add(sheetId);
  }
}
