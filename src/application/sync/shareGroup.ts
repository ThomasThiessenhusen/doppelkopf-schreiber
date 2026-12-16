import * as Crypto from 'expo-crypto';

import { repositories } from '@/application/stores/repositories';
import type { SheetOp } from '@/application/sync/captureChanges';
import { withGroupLock } from '@/application/sync/groupLock';
import { opsToEntries } from '@/application/sync/outbox';
import {
  gameToPayload,
  groupToPayload,
  PayloadTooLargeError,
  playerToPayload,
  sheetToPayload,
  UnknownPlayerError,
} from '@/application/sync/payloads';
import { MAX_GAMES_PER_SHEET, MAX_SHEETS_PER_GROUP } from '@/application/sync/syncingRepositories';
import { newId } from '@/core/id';
import { SYNC_BASE_URL, type SyncApi } from '@/data/sync/syncApi';
import type { ChangeInput, CreateGroupRequest, SyncKind } from '@/data/sync/syncApiTypes';
import type { EntityKey, OutboxEntry, PlayerLink, SharedGroupState } from '@/data/sync/syncState';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';

/** Server-Limit: Eintraege (Gruppe, Spieler, Boegen, Spiele) je Gruppe. */
export const MAX_ENTRIES_PER_GROUP = 6000;
/** `initial` darf hoechstens 256 KB haben (ganzer Request-Body); etwas Reserve. */
export const INITIAL_BUDGET_BYTES = 250000;

const WEB_JOIN_BASE = 'https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=';

export type ShareProblem =
  | { kind: 'duplicateNames'; names: string[] }
  | { kind: 'tooManySheets'; count: number }
  | { kind: 'sheetTooLong'; sheetId: string; title: string | null; games: number }
  | { kind: 'tooManyEntries'; count: number }
  | { kind: 'noDisplayName' }
  /** Bogen- (gameId null) oder Spiel-Payload > 16 KB (z. B. lange Notiz). */
  | { kind: 'payloadTooLarge'; sheetId: string; gameId: string | null }
  /** Bogen oder Spiel verweist auf einen Spieler, der weder Mitspieler noch Vertretung ist. */
  | { kind: 'unknownPlayer'; sheetId: string; gameId: string | null };

/** Die Gruppe kann (noch) nicht geteilt werden; `problems` nennt die Gruende. */
export class ShareCheckError extends Error {
  readonly problems: ShareProblem[];

  constructor(problems: ShareProblem[]) {
    super(`Gruppe kann nicht geteilt werden: ${problems.map((p) => p.kind).join(', ')}`);
    this.name = 'ShareCheckError';
    this.problems = problems;
  }
}

export function inviteLink(key: string): string {
  return `${SYNC_BASE_URL}/g/${key}`;
}

export function webJoinLink(key: string): string {
  return `${WEB_JOIN_BASE}${key}`;
}

/** 16 Zufallsbytes aus expo-crypto als 32 kleine Hex-Zeichen (Schluessel, Admin-Token). */
export function newSecret(): string {
  return Array.from(Crypto.getRandomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('');
}

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

async function groupSheets(groupId: string): Promise<GameSheet[]> {
  const all = (await repositories.rawGameSheet().loadAll()).filter((s) => s.groupId === groupId);
  // Feste Reihenfolge: aelteste Boegen zuerst (bestimmt, welche Koepfe in `initial` passen).
  return all.sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
}

/** Lokale Spieler, auf die die Boegen verweisen (Mitspieler, Gaeste und Stammspieler). */
async function referencedPlayers(sheets: readonly GameSheet[]): Promise<Player[]> {
  const ids = new Set<string>();
  for (const s of sheets) {
    for (const id of s.playerIds) ids.add(id);
    for (const sub of s.substitutions) {
      ids.add(sub.substituteId);
      ids.add(sub.mainPlayerId);
    }
  }
  return (await repositories.player().loadAll()).filter((p) => ids.has(p.id));
}

async function displayName(): Promise<string | null> {
  const name = (await repositories.settings().load()).displayName;
  return name === null || name.trim() === '' ? null : name.trim();
}

/** Prueft vor dem Teilen: doppelte Spielernamen, Server-Grenzen, Anzeigename. */
export async function checkShareable(groupId: string): Promise<ShareProblem[]> {
  const sheets = await groupSheets(groupId);
  const players = await referencedPlayers(sheets);
  const problems: ShareProblem[] = [];

  const byName = new Map<string, string[]>();
  for (const p of players) {
    const k = nameKey(p.playerName);
    byName.set(k, [...(byName.get(k) ?? []), p.playerName]);
  }
  const dupes = [...byName.values()].filter((n) => n.length > 1).flat();
  if (dupes.length > 0) problems.push({ kind: 'duplicateNames', names: dupes.sort() });

  if (sheets.length > MAX_SHEETS_PER_GROUP) {
    problems.push({ kind: 'tooManySheets', count: sheets.length });
  }
  let gameTotal = 0;
  for (const s of sheets) {
    const n = [...allGames(s)].length;
    gameTotal += n;
    if (n > MAX_GAMES_PER_SHEET) {
      problems.push({ kind: 'sheetTooLong', sheetId: s.id, title: s.title, games: n });
    }
  }
  const entries = 1 + players.length + sheets.length + gameTotal;
  if (entries > MAX_ENTRIES_PER_GROUP) problems.push({ kind: 'tooManyEntries', count: entries });
  if ((await displayName()) === null) problems.push({ kind: 'noDisplayName' });
  problems.push(...payloadProblems(sheets, players));
  return problems;
}

/**
 * Baut alle Bogen- und Spiel-Payloads probeweise (Ruling 20 a), mit derselben Uebersetzung wie das
 * Teilen: jeder referenzierte lokale Spieler bekommt eine Gruppen-ID.
 */
function payloadProblems(sheets: readonly GameSheet[], players: readonly Player[]): ShareProblem[] {
  const toGroup = new Map(players.map((p) => [p.id, newId()]));
  const out: ShareProblem[] = [];
  const probe = (sheetId: string, gameId: string | null, build: () => unknown): void => {
    try {
      build();
    } catch (e) {
      if (e instanceof PayloadTooLargeError) out.push({ kind: 'payloadTooLarge', sheetId, gameId });
      else if (e instanceof UnknownPlayerError)
        out.push({ kind: 'unknownPlayer', sheetId, gameId });
      else throw e;
    }
  };
  for (const s of sheets) {
    probe(s.id, null, () => sheetToPayload(s, toGroup));
    for (const g of allGames(s)) probe(s.id, g.id, () => gameToPayload(g, toGroup));
  }
  return out;
}

/** Lokale -> Gruppen-Spieler-ID (ohne Aliase). */
function toGroupMap(links: Record<string, PlayerLink>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [gid, l] of Object.entries(links)) {
    if (l.aliasOf === undefined) map.set(l.localPlayerId, gid);
  }
  return map;
}

function change(
  kind: SyncKind,
  entityId: string,
  payload: unknown,
  baseVersion: number,
  deviceName: string,
): ChangeInput {
  return {
    clientChangeId: newId(),
    kind,
    entityId,
    sheetId: null,
    baseVersion,
    expectedGameNumber: null,
    forceAppend: false,
    deleted: false,
    payload,
    deviceName,
  };
}

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

/**
 * Teilt eine lokale Gruppe (Ruling 18, im Gruppen-Lock): (1) Schluessel, Token und Verknuepfungen
 * speichern (serverCreated false), (2) Gruppe mit Spielern und so vielen Bogenkoepfen anlegen, wie
 * in 256 KB passen, (3) uebrige Boegen und alle Spiele in den Ausgang, serverCreated true,
 * (4) Abgleich anstossen. Vorhandener Zustand mit serverCreated false: fortsetzen mit denselben
 * Schluesseln (Ruling 19: Ausgang neu aus den lokalen Daten, Versionen vom Server).
 * Wirft ShareCheckError bei Problemen (vor jeder Aenderung).
 */
export async function shareGroup(groupId: string, api: SyncApi): Promise<{ inviteLink: string }> {
  const key = await withGroupLock(groupId, () => shareLocked(groupId, api));
  // Ausserhalb des Locks: startet einen Durchgang (syncStore).
  repositories.captureDeps().onQueued(groupId);
  return { inviteLink: inviteLink(key) };
}

/** Setzt ein abgebrochenes Teilen fort (syncStore statt eines Durchgangs, Ruling 20 c). */
export async function resumeShare(groupId: string, api: SyncApi): Promise<void> {
  const state = await repositories.syncState().loadGroup(groupId);
  if (state === null || state.status !== 'shared' || state.serverCreated) return;
  await shareGroup(groupId, api);
}

async function shareLocked(groupId: string, api: SyncApi): Promise<string> {
  const sync = repositories.syncState();
  const existing = await sync.loadGroup(groupId);
  if (existing !== null && existing.status === 'shared' && existing.serverCreated) {
    return existing.groupKey;
  }
  const problems = await checkShareable(groupId);
  if (problems.length > 0) throw new ShareCheckError(problems);
  const group = await repositories.rawSheetGroup().load(groupId);
  if (group === null) throw new Error(`Gruppe ${groupId} nicht gefunden`);
  const deviceName = (await displayName())!;
  const resume = existing !== null && existing.status === 'shared';

  // Ruling 19 (A): alles im Ausgang ist ungesendet (Abgleich ueberspringt die Gruppe) und lokal
  // schon gespeichert; der Ausgang wird unten vollstaendig neu aufgebaut.
  for (const e of await sync.loadOutbox(groupId)) await sync.deleteOutboxEntry(e.id);

  // (1) Schluessel, Token, Verknuepfungen vor dem Senden speichern.
  let state: SharedGroupState;
  if (resume) {
    state = existing;
  } else {
    const groupKey = newSecret();
    let adminToken = newSecret();
    while (adminToken === groupKey) adminToken = newSecret();
    state = {
      groupId,
      groupKey,
      adminToken,
      lastSeq: 0,
      status: 'shared',
      versions: {},
      playerLinks: {},
      gameOrder: {},
      pausedRecords: [],
      uploadComplete: false,
      pendingKey: null,
      serverCreated: false,
    };
  }
  const sheets = await groupSheets(groupId);
  const links = { ...state.playerLinks };
  const linked = toGroupMap(links);
  for (const p of await referencedPlayers(sheets)) {
    if (!linked.has(p.id)) links[newId()] = { localPlayerId: p.id, groupName: p.playerName };
  }
  state = { ...state, playerLinks: links, serverCreated: false, uploadComplete: false };
  await sync.saveGroup(state);

  // (2) Gruppe anlegen: Gruppe + Spieler + Bogenkoepfe bis 256 KB.
  const toGroup = toGroupMap(links);
  const playerIds = [...toGroup.values()];
  const sheetPayloads = new Map(sheets.map((s) => [s.id, sheetToPayload(s, toGroup)]));
  const req: CreateGroupRequest = {
    groupKey: state.groupKey,
    adminToken: state.adminToken!,
    name: group.name,
    deviceName,
    initial: [
      change('group', groupId, groupToPayload(group), 0, deviceName),
      ...playerIds.map((gid) =>
        change('player', gid, playerToPayload(links[gid]!.groupName), 0, deviceName),
      ),
    ],
  };
  for (const s of sheets) {
    const next = [...req.initial, change('sheet', s.id, sheetPayloads.get(s.id), 0, deviceName)];
    if (utf8Bytes({ ...req, initial: next }) > INITIAL_BUDGET_BYTES) break;
    req.initial = next;
  }
  const created = await api.createGroup(req);

  // (3) Versionen: frisch = 1 fuer alles aus initial; fortgesetzt = vom Server (Ruling 19 P),
  // denn eine Wiederholung legt nichts neu an und das damalige initial kann anders gewesen sein.
  const versions: Record<EntityKey, number> = {};
  const serverPayload = new Map<EntityKey, string>();
  /** Auf dem Server lebende Boegen (nur beim Fortsetzen bekannt). */
  const serverSheets = new Map<string, boolean>();
  let lastSeq = created.seq;
  if (resume) {
    const pulled = await api.pullAll(state.groupKey, 0);
    lastSeq = pulled.seq;
    for (const r of pulled.changes) {
      const k: EntityKey = `${r.kind}:${r.entityId}`;
      if (r.version >= (versions[k] ?? 0)) serverPayload.set(k, JSON.stringify(r.payload));
      if (r.kind === 'sheet' && r.version >= (versions[k] ?? 0)) {
        serverSheets.set(r.entityId, !r.deleted);
      }
      versions[k] = Math.max(versions[k] ?? 0, r.version);
    }
  } else {
    for (const c of req.initial) {
      const k: EntityKey = `${c.kind}:${c.entityId}`;
      versions[k] = 1;
      serverPayload.set(k, JSON.stringify(c.payload));
    }
  }
  const differs = (k: EntityKey, payload: unknown): boolean =>
    serverPayload.get(k) !== JSON.stringify(payload);

  const head: ChangeInput[] = [];
  const groupPayload = groupToPayload(group);
  if (differs(`group:${groupId}`, groupPayload)) {
    head.push(
      change('group', groupId, groupPayload, versions[`group:${groupId}`] ?? 0, deviceName),
    );
  }
  for (const gid of playerIds) {
    const payload = playerToPayload(links[gid]!.groupName);
    if (differs(`player:${gid}`, payload)) {
      head.push(change('player', gid, payload, versions[`player:${gid}`] ?? 0, deviceName));
    }
  }
  const ops: SheetOp[] = [];
  for (const s of sheets) {
    if (differs(`sheet:${s.id}`, sheetPayloads.get(s.id)))
      ops.push({ kind: 'sheetUpsert', sheet: s });
  }
  // Ruling 20 (b): inzwischen lokal geloeschte oder verschobene Boegen auch auf dem Server loeschen.
  const local = new Set(sheets.map((s) => s.id));
  for (const [sheetId, live] of serverSheets) {
    if (live && !local.has(sheetId)) ops.push({ kind: 'sheetDelete', sheetId });
  }
  for (const s of sheets) {
    for (const game of allGames(s)) ops.push({ kind: 'gameAdd', sheetId: s.id, game });
  }
  state = { ...state, versions, lastSeq, gameOrder: {}, pausedRecords: [] };
  const counts = new Map<string, number>();
  const entries: OutboxEntry[] = [
    ...head.map((c, i) => ({
      id: c.clientChangeId,
      groupId,
      seqNo: i + 1,
      change: c,
      decision: null,
      chainedTo: null,
    })),
    ...opsToEntries(state, ops, {
      deviceName,
      nextSeqNo: head.length + 1,
      // Erwartungsnummern 1..n je Bogen (der Server kennt noch keine Spiele).
      localGameCount: (sheetId) => {
        const n = (counts.get(sheetId) ?? 0) + 1;
        counts.set(sheetId, n);
        return n;
      },
      toGroup,
      pending: [],
    }),
  ];
  // Erst der Ausgang, dann serverCreated: bricht es dazwischen ab, baut das Fortsetzen neu auf.
  for (const e of entries) await sync.saveOutboxEntry(e);
  await sync.saveGroup({ ...state, serverCreated: true, uploadComplete: entries.length === 0 });
  return state.groupKey;
}
