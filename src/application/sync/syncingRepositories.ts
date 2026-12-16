import { diffSheet, type SheetOp } from '@/application/sync/captureChanges';
import { withGroupLock } from '@/application/sync/groupLock';
import { opsToEntries } from '@/application/sync/outbox';
import {
  groupToPayload,
  playerToPayload,
  sheetWithGames,
  UnknownPlayerError,
} from '@/application/sync/payloads';
import { newId } from '@/core/id';
import type { GameSheetRepository } from '@/data/repositories/gameSheetRepository';
import type { PlayerRepository } from '@/data/repositories/playerRepository';
import type { SheetGroupRepository } from '@/data/repositories/sheetGroupRepository';
import type { ChangeInput } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import type { SyncStateRepository } from '@/data/sync/syncStateRepository';
import { allGames, gameSheetToJson, type GameSheet } from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';

export interface CaptureDeps {
  syncState: SyncStateRepository;
  /** Lokale Spieler (Spielername fuer neu verknuepfte Gruppen-Spieler, Ruling 3). */
  player: PlayerRepository;
  /** Leer = der Abgleich setzt beim Senden den aktuellen Geraetenamen ein. */
  deviceName: () => string;
  /** Nach dem Erfassen (ausserhalb des Locks): startet einen Abgleich-Durchgang. */
  onQueued: (groupId: string) => void;
}

/** Server-Limit: Spiele je Bogen. */
export const MAX_GAMES_PER_SHEET = 100;
/** Server-Limit: Boegen je Gruppe. */
export const MAX_SHEETS_PER_GROUP = 50;

/** Die Aenderung wuerde ein Server-Limit ueberschreiten (100 Spiele je Bogen, 50 Boegen je Gruppe). */
export class SyncLimitError extends Error {
  constructor() {
    super(
      `Server-Limit: hoechstens ${MAX_GAMES_PER_SHEET} Spiele je Bogen und ${MAX_SHEETS_PER_GROUP} Boegen je Gruppe`,
    );
    this.name = 'SyncLimitError';
  }
}

/**
 * Ein einfaches `save` wuerde in einer geteilten Gruppe Spiele entfernen, die inzwischen gespeichert
 * sind (veralteter Stand); Bearbeitungen laufen ueber `saveEdit`.
 */
export class StaleSheetError extends Error {
  constructor() {
    super('Veralteter Bogen: Spiele der geteilten Gruppe wuerden entfernt');
    this.name = 'StaleSheetError';
  }
}

/** Der Spielername ist in der Gruppe schon vergeben (Vergleich trim + toLocaleLowerCase). */
export class NameTakenError extends Error {
  readonly playerName: string;

  constructor(playerName: string) {
    super(`Spielername ${playerName} ist in der Gruppe schon vergeben`);
    this.name = 'NameTakenError';
    this.playerName = playerName;
  }
}

/** false, wenn der Bogen in einer geteilten Gruppe liegt und schon 100 Spiele hat. */
export function canAddGame(sheet: GameSheet, groupShared: boolean): boolean {
  return !groupShared || gameCount(sheet) < MAX_GAMES_PER_SHEET;
}

function gameCount(sheet: GameSheet): number {
  return [...allGames(sheet)].length;
}

export function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** Lokale -> Gruppen-Spieler-ID; Alias-Verknuepfungen (Ruling 16 c) werden nie gesendet. */
export function toGroupMap(state: SharedGroupState): Map<string, string> {
  const map = new Map<string, string>();
  for (const [groupPlayerId, link] of Object.entries(state.playerLinks)) {
    if (link.aliasOf === undefined) map.set(link.localPlayerId, groupPlayerId);
  }
  return map;
}

export function nextSeqNo(pending: readonly OutboxEntry[]): number {
  return pending.reduce((m, e) => Math.max(m, e.seqNo), 0) + 1;
}

async function sharedState(
  deps: CaptureDeps,
  groupId: string | null,
): Promise<SharedGroupState | null> {
  if (groupId === null) return null;
  const s = await deps.syncState.loadGroup(groupId);
  return s !== null && s.status === 'shared' ? s : null;
}

/** Sperrt mehrere Gruppen in fester Reihenfolge (keine Verklemmung bei Gegenrichtung). */
function withGroupLocks<T>(groupIds: readonly string[], fn: () => Promise<T>): Promise<T> {
  const sorted = [...new Set(groupIds)].sort();
  const run = (i: number): Promise<T> =>
    i === sorted.length ? fn() : withGroupLock(sorted[i]!, () => run(i + 1));
  return run(0);
}

/** Eintrag fuer group/player; verkettet mit einem noch offenen Eintrag derselben Entitaet. */
export function entityEntry(
  state: SharedGroupState,
  pending: readonly OutboxEntry[],
  seqNo: number,
  deviceName: string,
  kind: 'group' | 'player',
  entityId: string,
  payload: unknown,
): OutboxEntry {
  const prev = pending
    .filter((e) => e.change.kind === kind && e.change.entityId === entityId)
    .sort((a, b) => b.seqNo - a.seqNo)[0];
  const id = newId();
  const change: ChangeInput = {
    clientChangeId: id,
    kind,
    entityId,
    sheetId: null,
    // Verkettet: nur Platzhalter, bis der Vorgaenger bestaetigt ist (wie opsToEntries).
    baseVersion: prev === undefined ? (state.versions[`${kind}:${entityId}`] ?? 0) : 0,
    expectedGameNumber: null,
    forceAppend: false,
    deleted: false,
    payload,
    deviceName,
  };
  return { id, groupId: state.groupId, seqNo, change, decision: null, chainedTo: prev?.id ?? null };
}

/**
 * Legt fuer `localPlayer` einen Gruppen-Spieler an (ohne Lock, ohne Speichern): Verknuepfung im
 * zurueckgegebenen State und ein player-Eintrag. Wirft NameTakenError, wenn der Name belegt ist.
 */
function linkPlayer(
  state: SharedGroupState,
  pending: readonly OutboxEntry[],
  seqNo: number,
  deviceName: string,
  localPlayer: Player,
): { state: SharedGroupState; entry: OutboxEntry; groupPlayerId: string } {
  const key = nameKey(localPlayer.playerName);
  const names = Object.values(state.playerLinks).filter((l) => l.aliasOf === undefined);
  if (names.some((l) => nameKey(l.groupName) === key)) {
    throw new NameTakenError(localPlayer.playerName);
  }
  const groupPlayerId = newId();
  const entry = entityEntry(
    state,
    pending,
    seqNo,
    deviceName,
    'player',
    groupPlayerId,
    playerToPayload(localPlayer.playerName),
  );
  return {
    state: {
      ...state,
      playerLinks: {
        ...state.playerLinks,
        [groupPlayerId]: { localPlayerId: localPlayer.id, groupName: localPlayer.playerName },
      },
    },
    entry,
    groupPlayerId,
  };
}

/**
 * Verknuepft `localPlayer` mit einem neuen Gruppen-Spieler der geteilten Gruppe und legt den
 * player-Eintrag an (Ruling 3); liefert die Gruppen-Spieler-ID. Ist er schon verknuepft, bleibt
 * alles unveraendert. Laeuft im Gruppen-Lock: nicht aus einer gesperrten Funktion aufrufen.
 */
export async function ensureGroupPlayer(
  groupId: string,
  localPlayer: Player,
  deps: CaptureDeps,
): Promise<string> {
  const result = await withGroupLock(groupId, async () => {
    const state = await sharedState(deps, groupId);
    if (state === null) throw new Error(`Gruppe ${groupId} ist nicht geteilt`);
    const existing = toGroupMap(state).get(localPlayer.id);
    if (existing !== undefined) return { id: existing, queued: false };
    const pending = await deps.syncState.loadOutbox(groupId);
    const linked = linkPlayer(state, pending, nextSeqNo(pending), deps.deviceName(), localPlayer);
    await commit(deps, [{ before: state, state: linked.state, entries: [linked.entry] }], () =>
      Promise.resolve(),
    );
    return { id: linked.groupPlayerId, queued: true };
  });
  if (result.queued) deps.onQueued(groupId);
  return result.id;
}

/** Erfasste Aenderung einer Gruppe: State vorher/nachher (Verknuepfungen) und neue Eintraege. */
interface Capture {
  before: SharedGroupState;
  state: SharedGroupState;
  entries: OutboxEntry[];
}

/**
 * Uebersetzt Bogen-Operationen fuer eine Gruppe. Unverknuepfte lokale Spieler bekommen vorher
 * einen Gruppen-Spieler (ihre Eintraege liegen davor). PayloadTooLarge-, NameTaken- und
 * UnknownPlayer-Fehler (Spieler lokal unbekannt) gehen durch. `sheetGames` = Spielzahl des
 * Bogens nach der Aenderung; neue Spiele bekommen die hinteren Nummern (hinein verschoben: 1..n).
 */
async function captureOps(
  state: SharedGroupState,
  ops: SheetOp[],
  sheetGames: number,
  deps: CaptureDeps,
): Promise<Capture> {
  const pending = await deps.syncState.loadOutbox(state.groupId);
  const seq = nextSeqNo(pending);
  const deviceName = deps.deviceName();
  const adds = ops.filter((o) => o.kind === 'gameAdd').length;
  let players: readonly Player[] | null = null;
  let cur = state;
  const playerEntries: OutboxEntry[] = [];

  for (;;) {
    let counted = 0;
    try {
      const entries = opsToEntries(cur, ops, {
        deviceName,
        nextSeqNo: seq + playerEntries.length,
        localGameCount: () => sheetGames - adds + ++counted,
        toGroup: toGroupMap(cur),
        pending: [...pending, ...playerEntries],
      });
      return { before: state, state: cur, entries: [...playerEntries, ...entries] };
    } catch (e) {
      if (!(e instanceof UnknownPlayerError)) throw e;
      players ??= await deps.player.loadAll();
      const p = players.find((x) => x.id === e.groupPlayerId);
      if (p === undefined) throw e;
      const all = [...pending, ...playerEntries];
      const linked = linkPlayer(cur, all, seq + playerEntries.length, deviceName, p);
      cur = linked.state;
      playerEntries.push(linked.entry);
    }
  }
}

/**
 * Speichert State und Eintraege, dann `write` (lokales Speichern). Scheitert `write`, werden
 * Eintraege und State zurueckgenommen — kein Eintrag ohne lokale Aenderung.
 */
async function commit(
  deps: CaptureDeps,
  captures: readonly Capture[],
  write: () => Promise<void>,
): Promise<void> {
  for (const c of captures) {
    if (c.state !== c.before) await deps.syncState.saveGroup(c.state);
    for (const e of c.entries) await deps.syncState.saveOutboxEntry(e);
  }
  try {
    await write();
  } catch (err) {
    for (const c of captures) {
      for (const e of c.entries) await deps.syncState.deleteOutboxEntry(e.id);
      if (c.state !== c.before) await deps.syncState.saveGroup(c.before);
    }
    throw err;
  }
}

/** Aenderungsunabhaengiger Vergleichsschluessel eines Bogens (ohne Verwaltungsfelder). */
function sheetKey(sheet: GameSheet): string {
  const { updatedAt: _updatedAt, dirty: _dirty, ...rest } = gameSheetToJson(sheet);
  return JSON.stringify(rest);
}

/**
 * Wendet die Bearbeitung `base` -> `edited` auf den gespeicherten Stand an (Ruling 16 a): nur die
 * eigene Aenderung zaehlt; inzwischen empfangene Spiele bleiben, neue Spiele kommen ans Ende.
 */
export function rebaseEdit(stored: GameSheet, base: GameSheet, edited: GameSheet): GameSheet {
  if (sheetKey(stored) === sheetKey(base)) return edited;
  const ops = diffSheet(base, edited);
  // Kopf je Feld (Ruling 17): nur die vom Nutzer geaenderten Felder ueberschreiben den Stand.
  const head: Record<string, unknown> = {
    ...stored,
    updatedAt: edited.updatedAt,
    dirty: edited.dirty,
  };
  for (const k of Object.keys(edited) as (keyof GameSheet)[]) {
    if (HEAD_SKIP.has(k)) continue;
    if (JSON.stringify(base[k]) !== JSON.stringify(edited[k])) head[k] = edited[k];
  }
  const games = [...allGames(stored)];
  for (const op of ops) {
    if (op.kind === 'gameDelete') {
      const i = games.findIndex((g) => g.id === op.gameId);
      if (i >= 0) games.splice(i, 1);
    } else if (op.kind === 'gameUpdate') {
      const i = games.findIndex((g) => g.id === op.game.id);
      if (i >= 0) games[i] = op.game;
    } else if (op.kind === 'gameAdd' && !games.some((g) => g.id === op.game.id)) {
      games.push(op.game);
    }
  }
  return sheetWithGames(head as unknown as GameSheet, games);
}

/** Keine Kopf-Felder: Identitaet, Spiele und Verwaltung. */
const HEAD_SKIP = new Set<string>(['id', 'rounds', 'updatedAt', 'dirty']);

/** true, wenn `after` Spiele von `before` nicht mehr enthaelt. */
function dropsGames(before: GameSheet, after: GameSheet): boolean {
  const ids = new Set([...allGames(after)].map((g) => g.id));
  return [...allGames(before)].some((g) => !ids.has(g.id));
}

/**
 * Erfasst lokale Aenderungen an Boegen geteilter Gruppen als Ausgangseintraege. Nur fuer App-Code:
 * der Abgleich schreibt ueber das innere Repository (sonst wuerde Empfangenes erneut gesendet).
 */
export function wrapGameSheetRepository(
  inner: GameSheetRepository,
  deps: CaptureDeps,
): GameSheetRepository {
  /** Bildet den zu speichernden Stand aus dem gespeicherten (`shared` = Gruppe geteilt). */
  type Build = (before: GameSheet | null, shared: boolean) => GameSheet | null;

  /** Prueft die Server-Grenzen fuer einen Bogen in der geteilten Gruppe `groupId`. */
  async function checkLimits(
    after: GameSheet,
    before: GameSheet | null,
    groupId: string,
  ): Promise<void> {
    if (gameCount(after) > MAX_GAMES_PER_SHEET) throw new SyncLimitError();
    if (before === null || before.groupId !== groupId) {
      const others = (await inner.loadAll()).filter(
        (s) => s.groupId === groupId && s.id !== after.id,
      );
      if (others.length + 1 > MAX_SHEETS_PER_GROUP) throw new SyncLimitError();
    }
  }

  /** Ein Durchgang; `null` = Bogen wurde zwischenzeitlich in eine andere Gruppe verschoben. */
  async function attempt(
    sheetId: string,
    newGroup: string | null,
    build: Build,
    strict: boolean,
    write: (after: GameSheet | null) => Promise<void>,
  ): Promise<{ queued: string[]; saved: GameSheet | null } | null> {
    const prior = await inner.load(sheetId);
    const priorGroup = prior?.groupId ?? null;
    const groups = [priorGroup, newGroup].filter((g): g is string => g !== null);
    const states = await Promise.all(groups.map((g) => sharedState(deps, g)));
    if (states.every((s) => s === null)) {
      const after = build(prior, false);
      await write(after);
      return { queued: [], saved: after };
    }
    // Ruling 15 (c): Erfassung im Gruppen-Lock, damit kein Durchgang dazwischen schreibt.
    return withGroupLocks(groups, async () => {
      const before = await inner.load(sheetId);
      const oldGroup = before?.groupId ?? null;
      if (oldGroup !== priorGroup) return null;
      const after = build(before, true);
      // Ruling 16 (a): ein einfaches save darf in geteilten Gruppen keine Spiele entfernen.
      if (strict && before !== null && after !== null && dropsGames(before, after)) {
        throw new StaleSheetError();
      }
      const oldState = await sharedState(deps, oldGroup);
      const newState = await sharedState(deps, newGroup);
      const captures: Capture[] = [];
      if (oldState !== null && oldGroup !== newGroup) {
        // Heraus verschoben oder geloescht: lokale Kopie bleibt bzw. wird lokal geloescht.
        captures.push(await captureOps(oldState, [{ kind: 'sheetDelete', sheetId }], 0, deps));
      }
      if (newState !== null && after !== null) {
        await checkLimits(after, before, newState.groupId);
        // Hinein verschoben (oder neu): Bogen und alle Spiele; sonst nur der Unterschied.
        const ops = diffSheet(oldGroup === newGroup ? before : null, after);
        if (ops.length > 0) captures.push(await captureOps(newState, ops, gameCount(after), deps));
      }
      // Ruling 4: Uebersetzung (Fehler!) vor dem lokalen Speichern.
      await commit(deps, captures, () => write(after));
      return { queued: captures.map((c) => c.state.groupId), saved: after };
    });
  }

  async function capture(
    sheetId: string,
    newGroup: string | null,
    build: Build,
    strict: boolean,
    write: (after: GameSheet | null) => Promise<void>,
  ): Promise<GameSheet | null> {
    for (;;) {
      const outcome = await attempt(sheetId, newGroup, build, strict, write);
      if (outcome === null) continue;
      for (const g of outcome.queued) deps.onQueued(g);
      return outcome.saved;
    }
  }

  const saveSheet = (after: GameSheet | null): Promise<void> => inner.save(after!);

  return {
    loadAll: () => inner.loadAll(),
    load: (id) => inner.load(id),
    async save(sheet) {
      await capture(sheet.id, sheet.groupId, () => sheet, true, saveSheet);
    },
    async saveEdit(base, edited) {
      const saved = await capture(
        edited.id,
        edited.groupId,
        (before, shared) => {
          if (!shared) return edited;
          // Fremd geloescht: nie still neu anlegen (Ruling 17).
          if (before === null) throw new StaleSheetError();
          return rebaseEdit(before, base, edited);
        },
        false,
        saveSheet,
      );
      return saved!;
    },
    async delete(id) {
      await capture(
        id,
        null,
        () => null,
        false,
        () => inner.delete(id),
      );
    },
  };
}

/** Erfasst Namens-/Typ-Aenderungen geteilter Gruppen als group-Eintrag. */
export function wrapSheetGroupRepository(
  inner: SheetGroupRepository,
  deps: CaptureDeps,
): SheetGroupRepository {
  return {
    loadAll: () => inner.loadAll(),
    load: (id) => inner.load(id),
    async save(group) {
      const payload = groupToPayload(group);
      const same = (g: Parameters<typeof groupToPayload>[0] | null): boolean =>
        g !== null && JSON.stringify(groupToPayload(g)) === JSON.stringify(payload);
      if ((await sharedState(deps, group.id)) === null || same(await inner.load(group.id))) {
        await inner.save(group);
        return;
      }
      const queued = await withGroupLock(group.id, async () => {
        const state = await sharedState(deps, group.id);
        if (state === null || same(await inner.load(group.id))) {
          await inner.save(group);
          return false;
        }
        const pending = await deps.syncState.loadOutbox(group.id);
        const entry = entityEntry(
          state,
          pending,
          nextSeqNo(pending),
          deps.deviceName(),
          'group',
          group.id,
          payload,
        );
        await commit(deps, [{ before: state, state, entries: [entry] }], () => inner.save(group));
        return true;
      });
      if (queued) deps.onQueued(group.id);
    },
    // Loeschen ist immer lokal (Abkoppeln vorher per syncStore.detachLocal).
    delete: (id) => inner.delete(id),
  };
}
