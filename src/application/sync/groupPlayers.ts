import { repositories } from '@/application/stores/repositories';
import { diffSheet } from '@/application/sync/captureChanges';
import { withGroupLock } from '@/application/sync/groupLock';
import { emitSheetsChanged } from '@/application/sync/sheetEvents';
import { opsToEntries } from '@/application/sync/outbox';
import { useSyncStore } from '@/application/sync/syncStore';
import {
  ensureGroupPlayer,
  entityEntry,
  nameKey,
  NameTakenError,
  nextSeqNo,
  toGroupMap,
} from '@/application/sync/syncingRepositories';
import type { OutboxEntry, PlayerLink, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { referencedPlayerIds, type GameSheet } from '@/domain/models/gameSheet';
import { createPlayer } from '@/domain/models/player';

/** Der lokale Spieler ist in der Gruppe schon mit einem anderen Gruppen-Spieler verknuepft. */
export class LocalPlayerLinkedError extends Error {
  constructor() {
    super('Der lokale Spieler ist in dieser Gruppe schon verknuepft');
    this.name = 'LocalPlayerLinkedError';
  }
}

/** Zusammenfuehren (oder Verknuepfen) ginge nur, wenn ein Bogen beide lokale Spieler enthaelt. */
export class MergeConflictError extends Error {
  constructor() {
    super('Ein Bogen der Gruppe enthaelt beide Spieler gleichzeitig');
    this.name = 'MergeConflictError';
  }
}

export interface PlayerGroupInfo {
  groupId: string;
  name: string;
  shared: boolean;
  /** Name in der geteilten Gruppe; null, wenn nicht verknuepft. */
  groupName: string | null;
}

/** Aktiver (nicht aliasierter) Link eines Gruppen-Spielers oder Fehler. */
function activeLink(state: SharedGroupState, groupPlayerId: string): PlayerLink {
  const link = state.playerLinks[groupPlayerId];
  if (link === undefined || link.aliasOf !== undefined) {
    throw new Error(`Unbekannter Gruppen-Spieler ${groupPlayerId}`);
  }
  return link;
}

async function loadShared(groupId: string): Promise<SharedGroupState> {
  const state = await repositories.syncState().loadGroup(groupId);
  if (state === null || state.status !== 'shared') {
    throw new Error(`Gruppe ${groupId} ist nicht geteilt`);
  }
  return state;
}

function triggerSync(groupId: string): void {
  void useSyncStore
    .getState()
    .syncNow(groupId)
    .catch(() => undefined);
}

/** Lokale Gruppen, in deren Boegen der Spieler vorkommt, plus geteilte Gruppen mit Verknuepfung. */
export async function groupsOfPlayer(localPlayerId: string): Promise<PlayerGroupInfo[]> {
  return (await groupsOfPlayers([localPlayerId])).get(localPlayerId) ?? [];
}

/** Wie groupsOfPlayer fuer mehrere Spieler; Boegen, Gruppen und Sync-Zustaende werden nur einmal geladen. */
export async function groupsOfPlayers(
  localPlayerIds: readonly string[],
): Promise<Map<string, PlayerGroupInfo[]>> {
  const [sheets, groups, states] = await Promise.all([
    repositories.rawGameSheet().loadAll(),
    repositories.rawSheetGroup().loadAll(),
    repositories.syncState().loadAllGroups(),
  ]);
  const names = new Map(groups.map((g) => [g.id, g.name]));
  const shared = new Map(states.filter((s) => s.status !== 'unshared').map((s) => [s.groupId, s]));
  const refs = sheets
    .filter((s) => s.groupId !== null)
    .map((s) => ({ groupId: s.groupId!, ids: new Set(referencedPlayerIds(s)) }));
  const out = new Map<string, PlayerGroupInfo[]>();
  for (const id of localPlayerIds) out.set(id, playerGroups(id, refs, names, shared));
  return out;
}

function playerGroups(
  localPlayerId: string,
  refs: readonly { groupId: string; ids: ReadonlySet<string> }[],
  names: ReadonlyMap<string, string>,
  shared: ReadonlyMap<string, SharedGroupState>,
): PlayerGroupInfo[] {
  const result = new Map<string, PlayerGroupInfo>();

  const groupNameOf = (groupId: string): string | null => {
    const links = Object.values(shared.get(groupId)?.playerLinks ?? {}).filter(
      (l) => l.localPlayerId === localPlayerId,
    );
    return (links.find((l) => l.aliasOf === undefined) ?? links[0])?.groupName ?? null;
  };
  const add = (groupId: string): void => {
    if (result.has(groupId)) return;
    result.set(groupId, {
      groupId,
      name: names.get(groupId) ?? groupId,
      shared: shared.has(groupId),
      groupName: groupNameOf(groupId),
    });
  };

  for (const r of refs) {
    if (r.ids.has(localPlayerId)) add(r.groupId);
  }
  for (const [groupId, state] of shared) {
    if (Object.values(state.playerLinks).some((l) => l.localPlayerId === localPlayerId)) {
      add(groupId);
    }
  }
  return [...result.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** true, wenn kein anderer Gruppen-Spieler (ausser `exceptGroupPlayerId`) so heisst. */
export async function isGroupNameFree(
  groupId: string,
  name: string,
  exceptGroupPlayerId?: string,
): Promise<boolean> {
  const state = await repositories.syncState().loadGroup(groupId);
  if (state === null) return true;
  return nameIsFree(state, name, exceptGroupPlayerId);
}

function nameIsFree(
  state: SharedGroupState,
  name: string,
  exceptGroupPlayerId: string | undefined,
): boolean {
  const key = nameKey(name);
  return !Object.entries(state.playerLinks).some(
    ([id, l]) =>
      l.aliasOf === undefined && id !== exceptGroupPlayerId && nameKey(l.groupName) === key,
  );
}

/** Gruppen gleicher Namen (nach Namensvergleich), je mindestens zwei Schreibweisen. */
export async function findDuplicateGroupNames(groupId: string): Promise<string[][]> {
  const state = await repositories.syncState().loadGroup(groupId);
  if (state === null) return [];
  const byKey = new Map<string, string[]>();
  for (const l of Object.values(state.playerLinks)) {
    if (l.aliasOf !== undefined) continue;
    const key = nameKey(l.groupName);
    byKey.set(key, [...(byKey.get(key) ?? []), l.groupName]);
  }
  return [...byKey.values()].filter((names) => names.length > 1);
}

/**
 * Aendert nur den Gruppennamen (Entscheidung 1a): Link-Name und player-Eintrag; der lokale
 * Spielername bleibt. Wirft NameTakenError, wenn der Name in der Gruppe vergeben ist.
 */
export async function renameInGroup(
  groupId: string,
  groupPlayerId: string,
  name: string,
): Promise<void> {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('Spielername darf nicht leer sein');
  const queued = await withGroupLock(groupId, async () => {
    const state = await loadShared(groupId);
    const link = activeLink(state, groupPlayerId);
    if (link.groupName === trimmed) return false;
    if (!nameIsFree(state, trimmed, groupPlayerId)) throw new NameTakenError(trimmed);
    const pending = await repositories.syncState().loadOutbox(groupId);
    const entry = entityEntry(
      state,
      pending,
      nextSeqNo(pending),
      repositories.captureDeps().deviceName(),
      'player',
      groupPlayerId,
      { playerName: trimmed },
    );
    await commit(
      state,
      {
        ...state,
        playerLinks: { ...state.playerLinks, [groupPlayerId]: { ...link, groupName: trimmed } },
      },
      [entry],
      [],
    );
    return true;
  });
  if (queued) triggerSync(groupId);
}

/**
 * Verknuepft einen lokalen Spieler (noch ohne Gruppen-Spieler) mit einem neuen Gruppen-Spieler
 * unter `groupName`; liefert dessen ID. Der lokale Name bleibt unveraendert (Ruling 3).
 */
export async function addPlayerToSharedGroup(
  groupId: string,
  localPlayerId: string,
  groupName: string,
): Promise<string> {
  const trimmed = groupName.trim();
  if (trimmed === '') throw new Error('Spielername darf nicht leer sein');
  const player = (await repositories.player().loadAll()).find((p) => p.id === localPlayerId);
  if (player === undefined) throw new Error(`Unbekannter lokaler Spieler ${localPlayerId}`);
  return ensureGroupPlayer(groupId, { ...player, playerName: trimmed }, repositories.captureDeps());
}

/** Ersetzt die lokale Spieler-ID `from` durch `to` in Kopf, Spielen und Vertretungen. */
function replacePlayer(sheet: GameSheet, from: string, to: string): GameSheet {
  const swap = (id: string): string => (id === from ? to : id);
  const rounds = sheet.rounds.map((r) => ({
    ...r,
    games: r.games.map((g): Game => {
      const points =
        g.pointsByPlayerId === undefined
          ? {}
          : {
              pointsByPlayerId: Object.fromEntries(
                Object.entries(g.pointsByPlayerId).map(([k, v]) => [swap(k), v]),
              ),
            };
      return {
        ...g,
        rePlayerIds: g.rePlayerIds.map(swap),
        contraPlayerIds: g.contraPlayerIds.map(swap),
        sittingOutPlayerId: g.sittingOutPlayerId === null ? null : swap(g.sittingOutPlayerId),
        ...points,
      };
    }),
  }));
  return {
    ...sheet,
    rounds,
    playerIds: sheet.playerIds.map(swap),
    substitutions: sheet.substitutions.map((s) => ({
      substituteId: swap(s.substituteId),
      mainPlayerId: swap(s.mainPlayerId),
    })),
    updatedAt: new Date(),
    dirty: true,
  };
}

/**
 * Plant das Umschreiben lokaler Spieler-IDs in den Boegen der Gruppe. Wirft MergeConflictError,
 * wenn ein Bogen beide Spieler enthaelt (Ergebnis waere ein doppelter Spieler).
 */
async function planRewrite(
  groupId: string,
  from: string,
  to: string,
): Promise<{ before: GameSheet; after: GameSheet }[]> {
  const sheets = (await repositories.rawGameSheet().loadAll()).filter((s) => s.groupId === groupId);
  const plan: { before: GameSheet; after: GameSheet }[] = [];
  for (const before of sheets) {
    const ids = referencedPlayerIds(before);
    if (!ids.includes(from)) continue;
    if (ids.includes(to)) throw new MergeConflictError();
    plan.push({ before, after: replacePlayer(before, from, to) });
  }
  return plan;
}

/**
 * Speichert State, Eintraege und Boegen; scheitert ein Schritt, wird alles Geschriebene
 * zurueckgenommen (Boegen, Eintraege, State).
 */
async function commit(
  before: SharedGroupState,
  after: SharedGroupState,
  entries: readonly OutboxEntry[],
  sheets: readonly { before: GameSheet; after: GameSheet }[],
): Promise<void> {
  const syncState = repositories.syncState();
  const sheetRepo = repositories.rawGameSheet();
  const savedEntries: OutboxEntry[] = [];
  const savedSheets: GameSheet[] = [];
  let stateSaved = false;
  try {
    await syncState.saveGroup(after);
    stateSaved = true;
    for (const e of entries) {
      await syncState.saveOutboxEntry(e);
      savedEntries.push(e);
    }
    for (const s of sheets) {
      await sheetRepo.save(s.after);
      savedSheets.push(s.before);
    }
  } catch (err) {
    for (const s of savedSheets) await sheetRepo.save(s);
    for (const e of savedEntries) await syncState.deleteOutboxEntry(e.id);
    if (stateSaved) await syncState.saveGroup(before);
    throw err;
  }
}

/** Setzt `groupPlayerId` (samt Aliase) auf `newLocalId` und schreibt die Boegen der Gruppe um. */
async function relink(
  groupId: string,
  groupPlayerId: string,
  newLocalId: string,
  checkTaken: boolean,
): Promise<void> {
  await withGroupLock(groupId, async () => {
    const state = await loadShared(groupId);
    const link = activeLink(state, groupPlayerId);
    if (link.localPlayerId === newLocalId) return;
    if (checkTaken && toGroupMap(state).has(newLocalId)) {
      throw new LocalPlayerLinkedError();
    }
    const plan = await planRewrite(groupId, link.localPlayerId, newLocalId);
    const links: Record<string, PlayerLink> = {};
    for (const [id, l] of Object.entries(state.playerLinks)) {
      const mine = id === groupPlayerId || l.aliasOf === groupPlayerId;
      links[id] = mine ? { ...l, localPlayerId: newLocalId } : l;
    }
    await commit(state, { ...state, playerLinks: links }, [], plan);
    emitSheetsChanged(plan.map((p) => p.after.id));
  });
}

/** Verknuepft den Gruppen-Spieler mit einem anderen lokalen Spieler; nichts wird gesendet. */
export async function linkPlayer(
  groupId: string,
  groupPlayerId: string,
  localPlayerId: string,
): Promise<void> {
  const exists = (await repositories.player().loadAll()).some((p) => p.id === localPlayerId);
  if (!exists) throw new Error(`Unbekannter lokaler Spieler ${localPlayerId}`);
  await relink(groupId, groupPlayerId, localPlayerId, true);
}

/**
 * Loest den Gruppen-Spieler vom lokalen Spieler: legt einen neuen lokalen Spieler mit dem
 * Gruppennamen an und schreibt die Boegen der Gruppe lokal um (Gruppen-IDs bleiben, nichts wird
 * gesendet). Liefert die ID des neuen lokalen Spielers.
 */
export async function unlinkPlayer(groupId: string, groupPlayerId: string): Promise<string> {
  const state = await loadShared(groupId);
  const player = createPlayer({ playerName: activeLink(state, groupPlayerId).groupName });
  await repositories.player().save(player);
  try {
    await relink(groupId, groupPlayerId, player.id, false);
  } catch (err) {
    await repositories.player().delete(player.id);
    throw err;
  }
  return player.id;
}

/**
 * Fuehrt zwei Gruppen-Spieler zusammen (auf ausdrueckliche Anweisung des Nutzers): Boegen und
 * Spiele der Gruppe werden lokal auf den bleibenden Spieler umgeschrieben und als Updates
 * gesendet, danach folgt der Tombstone `{ mergedInto }` fuer den anderen (Ruling 9); dessen Link
 * bleibt als Alias.
 */
export async function mergeInGroup(
  groupId: string,
  keepGroupPlayerId: string,
  dropGroupPlayerId: string,
): Promise<void> {
  if (keepGroupPlayerId === dropGroupPlayerId) throw new Error('Gleicher Spieler');
  await withGroupLock(groupId, async () => {
    const state = await loadShared(groupId);
    const keep = activeLink(state, keepGroupPlayerId);
    const drop = activeLink(state, dropGroupPlayerId);
    const plan =
      keep.localPlayerId === drop.localPlayerId
        ? []
        : await planRewrite(groupId, drop.localPlayerId, keep.localPlayerId);
    const next: SharedGroupState = {
      ...state,
      playerLinks: {
        ...state.playerLinks,
        [dropGroupPlayerId]: {
          localPlayerId: keep.localPlayerId,
          groupName: drop.groupName,
          aliasOf: keepGroupPlayerId,
        },
      },
    };
    // Uebersetzung mit dem neuen State (Alias wird uebersprungen), vor jedem Schreiben (Ruling 4).
    const pending = [...(await repositories.syncState().loadOutbox(groupId))];
    const deviceName = repositories.captureDeps().deviceName();
    const entries: OutboxEntry[] = [];
    for (const p of plan) {
      const ops = diffSheet(p.before, p.after);
      const made = opsToEntries(next, ops, {
        deviceName,
        nextSeqNo: nextSeqNo(pending),
        localGameCount: () => 0,
        toGroup: toGroupMap(next),
        pending,
      });
      entries.push(...made);
      pending.push(...made);
    }
    const tomb = entityEntry(
      state,
      pending,
      nextSeqNo(pending),
      deviceName,
      'player',
      dropGroupPlayerId,
      { mergedInto: keepGroupPlayerId },
    );
    // Der Tombstone wartet auf das letzte Update dieses Aufrufs (kein Vorlauf vor den Updates).
    const last = entries[entries.length - 1];
    entries.push({
      ...tomb,
      chainedTo: last?.id ?? tomb.chainedTo,
      change: {
        ...tomb.change,
        deleted: true,
        baseVersion: state.versions[`player:${dropGroupPlayerId}`] ?? 0,
      },
    });
    await commit(state, next, entries, plan);
    emitSheetsChanged(plan.map((p) => p.after.id));
  });
  triggerSync(groupId);
}
