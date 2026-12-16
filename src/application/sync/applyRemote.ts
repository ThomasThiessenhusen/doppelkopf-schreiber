import {
  applyGroupPayload,
  gameFromPayload,
  rebuildRounds,
  sheetFromPayload,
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
  /** Lokale Gruppe; ohne sie wird eine Gruppen-Aenderung nicht uebernommen. */
  group?: SheetGroup | null;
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

export type Notice = { kind: 'groupRenamed' | 'playerRenamedInGroup'; text: string };

export interface RemoteResult {
  state: SharedGroupState;
  sheetsToSave: GameSheet[];
  sheetsToDelete: string[];
  group: SheetGroup | null;
  playersToCreate: Player[];
  notices: Notice[];
  question: PlayerQuestion | null;
}

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function payloadString(payload: unknown, key: string): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const v = (payload as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

/**
 * Wendet Server-Aenderungen in `seq`-Reihenfolge an (rein, ohne Mutation der Eingaben).
 * Echo: Version <= bekannte Version. Eine offene Spielerfrage haelt den Rest in `pausedRecords`
 * an; `lastSeq` reicht dann nur bis vor den fragenden Eintrag.
 */
export function applyRemote(
  state: SharedGroupState,
  records: ChangeRecord[],
  local: LocalView,
): RemoteResult {
  const versions: Record<EntityKey, number> = { ...state.versions };
  const links: Record<string, PlayerLink> = { ...state.playerLinks };
  const gameOrder: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(state.gameOrder)) gameOrder[k] = [...v];

  const sheets = new Map(local.sheets);
  const touched = new Set<string>();
  const sheetsToDelete: string[] = [];
  const playersToCreate: Player[] = [];
  const notices: Notice[] = [];
  let group: SheetGroup | null = null;
  let question: PlayerQuestion | null = null;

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
    const known = versions[key];
    if (known !== undefined && rec.version <= known) {
      lastSeq = Math.max(lastSeq, rec.seq);
      continue;
    }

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
      if (!applySheet(rec)) {
        lastSeq = Math.max(lastSeq, rec.seq);
        continue;
      }
    } else if (!applyGame(rec)) {
      lastSeq = Math.max(lastSeq, rec.seq);
      continue;
    }
    versions[key] = rec.version;
    lastSeq = Math.max(lastSeq, rec.seq);
  }

  const sheetsToSave: GameSheet[] = [];
  for (const sheetId of touched) {
    const sheet = sheets.get(sheetId);
    if (sheet === undefined) continue;
    const known = gamesOf(sheetId);
    const order = gameOrder[sheetId] ?? [];
    const inOrder = new Set(order);
    const inOrderGames: Game[] = order.flatMap((id) => {
      const g = known.get(id);
      return g === undefined ? [] : [g];
    });
    const pending = (local.pendingGames.get(sheetId) ?? []).filter((g) => !inOrder.has(g.id));
    const count = sheet.playerIds.length === 5 ? 5 : 4;
    sheetsToSave.push({
      ...sheet,
      rounds: rebuildRounds([...inOrderGames, ...pending], count),
      dirty: false,
    });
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
    notices,
    question,
  };

  // --- Teilschritte (nutzen den obigen Arbeitszustand) ---

  /** Gibt eine Frage zurueck, wenn der Spieler-Eintrag nicht ohne Rueckfrage anwendbar ist. */
  function applyPlayer(rec: ChangeRecord): PlayerQuestion | null {
    if (rec.deleted) {
      const keptId = payloadString(rec.payload, 'mergedInto');
      const dropped = links[rec.entityId];
      if (keptId === null || dropped === undefined) return null;
      const kept = links[keptId];
      if (kept === undefined) {
        links[keptId] = dropped;
      } else if (kept.localPlayerId !== dropped.localPlayerId) {
        return {
          kind: 'mergedGroupPlayers',
          keptGroupId: keptId,
          droppedGroupId: rec.entityId,
          localA: kept.localPlayerId,
          localB: dropped.localPlayerId,
        };
      }
      delete links[rec.entityId];
      return null;
    }
    const name = payloadString(rec.payload, 'playerName');
    if (name === null) return null;
    const link = links[rec.entityId];
    if (link !== undefined) {
      if (link.groupName !== name) {
        notices.push({
          kind: 'playerRenamedInGroup',
          text: `${link.groupName} -> ${name}`,
        });
        links[rec.entityId] = { ...link, groupName: name };
      }
      return null;
    }
    const linked = new Set(Object.values(links).map((l) => l.localPlayerId));
    const key = nameKey(name);
    const same = local.players.find((p) => !linked.has(p.id) && nameKey(p.playerName) === key);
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
    const base = group ?? local.group ?? null;
    if (base === null || rec.deleted) return;
    const next = applyGroupPayload(base, rec.payload);
    if (next.name !== base.name) {
      notices.push({ kind: 'groupRenamed', text: `${base.name} -> ${next.name}` });
    }
    group = next;
  }

  /** false = uebersprungen (nicht uebersetzbar). */
  function applySheet(rec: ChangeRecord): boolean {
    const id = rec.entityId;
    if (rec.deleted) {
      sheets.delete(id);
      touched.delete(id);
      delete gameOrder[id];
      gamesBySheet.delete(id);
      if (!sheetsToDelete.includes(id)) sheetsToDelete.push(id);
      return true;
    }
    try {
      const sheet = sheetFromPayload(id, state.groupId, rec.payload, toLocal(), []);
      const prev = sheets.get(id);
      sheets.set(id, prev === undefined ? sheet : { ...sheet, groupId: prev.groupId ?? sheet.groupId });
    } catch (e) {
      if (e instanceof UnknownPlayerError) return false;
      throw e;
    }
    const i = sheetsToDelete.indexOf(id);
    if (i >= 0) sheetsToDelete.splice(i, 1);
    touched.add(id);
    return true;
  }

  function applyGame(rec: ChangeRecord): boolean {
    const sheetId = rec.sheetId;
    if (sheetId === null || !sheets.has(sheetId)) return false;
    const order = gameOrder[sheetId] ?? (gameOrder[sheetId] = []);
    if (rec.deleted) {
      gameOrder[sheetId] = order.filter((g) => g !== rec.entityId);
      gamesOf(sheetId).delete(rec.entityId);
    } else {
      let game: Game;
      try {
        game = gameFromPayload(rec.entityId, rec.payload, toLocal());
      } catch (e) {
        if (e instanceof UnknownPlayerError) return false;
        throw e;
      }
      gamesOf(sheetId).set(game.id, game);
      if (!order.includes(game.id)) order.push(game.id);
    }
    touched.add(sheetId);
    return true;
  }
}
