import { repositories } from '@/application/stores/repositories';
import {
  applyRemote,
  FORBIDDEN_IDS,
  type LocalView,
  type Notice,
} from '@/application/sync/applyRemote';
import type { SheetOp } from '@/application/sync/captureChanges';
import { opsToEntries } from '@/application/sync/outbox';
import { withGroupLock } from '@/application/sync/groupLock';
import { emitSheetsChanged } from '@/application/sync/sheetEvents';
import { useSyncStore } from '@/application/sync/syncStore';
import type { SyncApi } from '@/data/sync/syncApi';
import type { ChangeRecord } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, PlayerLink, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import { createPlayer, type Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';

/** Beitritt braucht einen Anzeigenamen (Geraetename fuer spaetere Aenderungen), Ruling 21. */
export class NoDisplayNameError extends Error {
  constructor() {
    super('Zum Beitreten wird ein Anzeigename benoetigt');
    this.name = 'NoDisplayNameError';
  }
}

/** Die Beitritts-Entscheidungen sind unvollstaendig oder gesperrt (nie still zusammenfuehren). */
export class JoinDecisionError extends Error {
  /** Gruppen-Spieler-IDs, die nicht beitrittsfaehig entschieden sind. */
  readonly groupPlayerIds: string[];

  constructor(message: string, groupPlayerIds: string[]) {
    super(message);
    this.name = 'JoinDecisionError';
    this.groupPlayerIds = groupPlayerIds;
  }
}

/** Der Server-Stand ist nicht beitrittsfaehig (z. B. keine Gruppe). */
export class JoinSnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JoinSnapshotError';
  }
}

/** Beitritt kollidiert mit lokalem Bestand: Gruppe schon geteilt (anderer Schluessel) oder lokale ID belegt. */
export class JoinConflictError extends Error {
  readonly reason: 'alreadyShared' | 'localGroupIdClash';

  constructor(reason: 'alreadyShared' | 'localGroupIdClash') {
    super(
      reason === 'alreadyShared'
        ? 'Diese Gruppe ist hier schon mit einem anderen Schluessel geteilt'
        : 'Eine lokale Gruppe mit dieser ID existiert schon, ohne geteilt zu sein',
    );
    this.name = 'JoinConflictError';
    this.reason = reason;
  }
}

export interface JoinSnapshot {
  key: string;
  seq: number;
  records: ChangeRecord[];
}

export type PlayerDecision = { link: string } | { createNew: string };

/** Entscheidung je Gruppen-Spieler-ID. */
export type JoinDecisions = Record<string, PlayerDecision>;

export interface PlayerProposal {
  groupPlayerId: string;
  groupName: string;
  suggestion: PlayerDecision;
}

export interface JoinPlan {
  groupName: string;
  sheets: number;
  games: number;
  players: PlayerProposal[];
}

const KEY_RE = /^[0-9a-f]{32}$/i;
const KEY_IN_TEXT_RE = /(?:\/g\/|#join=)([0-9a-f]{32})(?![0-9a-z])/i;

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** Schluessel aus Link (`/g/<key>`, `#join=<key>`) oder nackt; sonst `null`. */
export function parseInviteKey(text: string): string | null {
  const t = text.trim();
  if (KEY_RE.test(t)) return t.toLowerCase();
  const m = KEY_IN_TEXT_RE.exec(t);
  return m === null ? null : m[1]!.toLowerCase();
}

/** Liest den ganzen Server-Stand (404/410 als SyncHttpError an den Aufrufer). */
export async function fetchSnapshot(key: string, api: SyncApi): Promise<JoinSnapshot> {
  const pulled = await api.pullAll(key, 0);
  return { key, seq: pulled.seq, records: pulled.changes };
}

/** Neuester Eintrag je Entitaet einer Art (hoechste Version, dann hoechste seq). */
function latest(records: readonly ChangeRecord[], kind: ChangeRecord['kind']): ChangeRecord[] {
  const byId = new Map<string, ChangeRecord>();
  for (const r of records) {
    if (r.kind !== kind) continue;
    const cur = byId.get(r.entityId);
    if (
      cur === undefined ||
      r.version > cur.version ||
      (r.version === cur.version && r.seq > cur.seq)
    ) {
      byId.set(r.entityId, r);
    }
  }
  return [...byId.values()].sort((a, b) => a.seq - b.seq);
}

function str(payload: unknown, key: string): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const v = (payload as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

/** Lebende Gruppen-Spieler mit ihrem Namen (zusammengefuehrte/geloeschte entfallen). */
function livePlayers(snapshot: JoinSnapshot): { id: string; name: string }[] {
  return latest(snapshot.records, 'player')
    .filter((r) => !r.deleted && !FORBIDDEN_IDS.has(r.entityId))
    .map((r) => ({ id: r.entityId, name: (str(r.payload, 'playerName') ?? '').trim() }));
}

/** Vorschau und Vorschlaege fuer die Rueckfrage; vergibt keine Verknuepfung selbststaendig. */
export function buildJoinPlan(snapshot: JoinSnapshot, localPlayers: readonly Player[]): JoinPlan {
  const group = latest(snapshot.records, 'group').find((r) => !r.deleted);
  const taken = new Set<string>();
  const players: PlayerProposal[] = livePlayers(snapshot).map((p) => {
    const same = localPlayers.find((l) => nameKey(l.playerName) === nameKey(p.name));
    // Ein lokaler Spieler wird hoechstens einmal vorgeschlagen.
    if (same !== undefined && !taken.has(same.id)) {
      taken.add(same.id);
      return { groupPlayerId: p.id, groupName: p.name, suggestion: { link: same.id } };
    }
    return { groupPlayerId: p.id, groupName: p.name, suggestion: { createNew: p.name } };
  });
  return {
    groupName: group === undefined ? '' : (str(group.payload, 'name') ?? ''),
    sheets: latest(snapshot.records, 'sheet').filter((r) => !r.deleted).length,
    games: latest(snapshot.records, 'game').filter((r) => !r.deleted).length,
    players,
  };
}

/**
 * Gruppen-Spieler-IDs, deren Entscheidung den Beitritt sperrt: `createNew` mit leerem oder
 * lokal (auch in einer anderen Entscheidung) schon vergebenem Namen, `link` auf einen lokalen
 * Spieler, den eine andere Entscheidung ebenfalls verwendet.
 */
export function validateJoinDecisions(
  decisions: JoinDecisions,
  localPlayers: readonly Player[],
): string[] {
  const localNames = new Set(localPlayers.map((p) => nameKey(p.playerName)));
  const linkCount = new Map<string, number>();
  const newCount = new Map<string, number>();
  for (const d of Object.values(decisions)) {
    if ('link' in d) linkCount.set(d.link, (linkCount.get(d.link) ?? 0) + 1);
    else newCount.set(nameKey(d.createNew), (newCount.get(nameKey(d.createNew)) ?? 0) + 1);
  }
  const blocked: string[] = [];
  for (const [id, d] of Object.entries(decisions)) {
    if ('link' in d) {
      if (linkCount.get(d.link)! > 1) blocked.push(id);
    } else {
      const k = nameKey(d.createNew);
      if (k === '' || localNames.has(k) || newCount.get(k)! > 1) blocked.push(id);
    }
  }
  return blocked;
}

/** Ergebnis eines Beitritts. */
export interface JoinResult {
  groupId: string;
  /** Hinweise aus der Uebernahme (auch in `syncStore.byGroup[groupId].notices`). */
  notices: Notice[];
  /** `true`: mit demselben Schluessel schon beigetreten, nichts wurde umgebaut. */
  alreadyJoined: boolean;
}

/**
 * Tritt einer Gruppe bei (Ruling 21/22): bestaetigte Verknuepfungen -> `applyRemote` mit dem ganzen
 * Server-Stand -> Speichern ueber die inneren Repositories im Gruppen-Lock. Andere lokale Gruppen
 * und Boegen bleiben unberuehrt. Schon geteilte Gruppen-ID: gleicher Schluessel -> nur Abgleich,
 * anderer -> JoinConflictError; lokale Gruppe ohne Sync-Zustand -> JoinConflictError. Nach
 * abgekoppelter Gruppe (`unshared`) ist ein Beitritt erlaubt: adminToken bleibt, lokale Spiele, die
 * dem Server fehlen, werden als neue Spiele in den Ausgang gelegt, lokale Boegen ohne Server-Stand
 * nur abgekoppelt. Danach startet ein normaler Abgleich.
 */
export async function applyJoin(
  snapshot: JoinSnapshot,
  decisions: JoinDecisions,
): Promise<JoinResult> {
  const groupRec = latest(snapshot.records, 'group').find((r) => !r.deleted);
  if (groupRec === undefined) throw new JoinSnapshotError('Der Server-Stand enthaelt keine Gruppe');
  const groupId = groupRec.entityId;
  if (FORBIDDEN_IDS.has(groupId)) throw new JoinSnapshotError(`verbotene Gruppen-ID ${groupId}`);

  const name = (await repositories.settings().load()).displayName;
  if (name === null || name.trim() === '') throw new NoDisplayNameError();

  const res = await withGroupLock(groupId, () =>
    joinLocked(snapshot, decisions, groupRec, name.trim()),
  );
  emitSheetsChanged(res.changed);
  if (res.notices.length > 0) {
    useSyncStore.setState((s) => {
      const cur = s.byGroup[groupId] ?? {
        status: 'idle' as const,
        lastSyncAt: null,
        decisions: [],
        question: null,
        notices: [],
      };
      return {
        byGroup: { ...s.byGroup, [groupId]: { ...cur, notices: [...cur.notices, ...res.notices] } },
      };
    });
  }
  void useSyncStore.getState().syncNow(groupId);
  return { groupId, notices: res.notices, alreadyJoined: res.alreadyJoined };
}

async function joinLocked(
  snapshot: JoinSnapshot,
  decisions: JoinDecisions,
  groupRec: ChangeRecord,
  deviceName: string,
): Promise<{ changed: string[]; notices: Notice[]; alreadyJoined: boolean }> {
  const groupId = groupRec.entityId;
  const sync = repositories.syncState();
  const old = await sync.loadGroup(groupId);
  if (old !== null && old.status !== 'unshared') {
    if (old.groupKey === snapshot.key) return { changed: [], notices: [], alreadyJoined: true };
    throw new JoinConflictError('alreadyShared');
  }
  const existingGroup = await repositories.rawSheetGroup().load(groupId);
  if (old === null && existingGroup !== null) throw new JoinConflictError('localGroupIdClash');

  const localPlayers = await repositories.player().loadAll();

  const live = livePlayers(snapshot);
  const missing = live.filter((p) => !Object.hasOwn(decisions, p.id)).map((p) => p.id);
  if (missing.length > 0) {
    throw new JoinDecisionError('Fuer jeden Gruppen-Spieler fehlt eine Entscheidung', missing);
  }
  const used = Object.fromEntries(live.map((p) => [p.id, decisions[p.id]!])) as JoinDecisions;
  const blocked = validateJoinDecisions(used, localPlayers);
  if (blocked.length > 0) {
    throw new JoinDecisionError('Spielername schon vergeben oder Verknuepfung doppelt', blocked);
  }

  // Verknuepfungen aus den bestaetigten Entscheidungen; neue Spieler erst beim Speichern anlegen.
  const links: Record<string, PlayerLink> = {};
  const created: Player[] = [];
  for (const p of live) {
    const d = used[p.id]!;
    if ('link' in d) {
      if (!localPlayers.some((l) => l.id === d.link)) {
        throw new JoinDecisionError('Lokaler Spieler unbekannt', [p.id]);
      }
      links[p.id] = { localPlayerId: d.link, groupName: p.name };
    } else {
      const player = createPlayer({ playerName: d.createNew });
      created.push(player);
      links[p.id] = { localPlayerId: player.id, groupName: p.name };
    }
  }
  // Zusammengefuehrte Gruppen-Spieler bleiben als Alias auf den behaltenen lesbar (spaete Spiele).
  for (const r of latest(snapshot.records, 'player')) {
    if (!r.deleted || FORBIDDEN_IDS.has(r.entityId)) continue;
    const keptId = str(r.payload, 'mergedInto');
    if (keptId === null || !Object.hasOwn(links, keptId) || Object.hasOwn(links, r.entityId)) {
      continue;
    }
    links[r.entityId] = { ...links[keptId]!, aliasOf: keptId };
  }

  const allSheets = await repositories.rawGameSheet().loadAll();
  const createdAt = new Date(groupRec.at);
  const baseGroup: SheetGroup = existingGroup ?? {
    id: groupId,
    name: str(groupRec.payload, 'name') ?? '',
    type: GroupType.season,
    createdAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
    updatedAt: new Date(),
    dirty: false,
  };

  const state: SharedGroupState = {
    groupId,
    groupKey: snapshot.key,
    adminToken: old?.adminToken ?? null,
    lastSeq: 0,
    status: 'shared',
    versions: {},
    playerLinks: links,
    gameOrder: {},
    pausedRecords: [],
    uploadComplete: true,
    pendingKey: null,
    serverCreated: true,
  };
  // Lokale Spiele der Gruppe, die der Server nicht kennt, bleiben erhalten (Ruling 22 d).
  const pendingGames = new Map<string, readonly Game[]>();
  for (const s of allSheets) {
    if (s.groupId === groupId) pendingGames.set(s.id, [...allGames(s)]);
  }
  const view: LocalView = {
    sheets: new Map<string, GameSheet>(allSheets.map((s) => [s.id, s])),
    players: [...localPlayers, ...created],
    pendingGames,
    group: baseGroup,
  };
  const r = applyRemote(state, snapshot.records, view);

  // Lokale Spiele, die nach dem Uebernehmen nicht in der Server-Reihenfolge stehen: neu einreihen.
  const ops: SheetOp[] = [];
  const counts = new Map<string, number>();
  for (const s of r.sheetsToSave) {
    const order = new Set(Object.hasOwn(r.state.gameOrder, s.id) ? r.state.gameOrder[s.id] : []);
    counts.set(s.id, order.size);
    for (const g of allGames(s)) {
      if (!order.has(g.id)) ops.push({ kind: 'gameAdd', sheetId: s.id, game: g });
    }
  }
  const toGroup = new Map<string, string>();
  for (const [gid, l] of Object.entries(r.state.playerLinks)) {
    if (l.aliasOf === undefined) toGroup.set(l.localPlayerId, gid);
  }
  const entries: OutboxEntry[] =
    ops.length === 0
      ? []
      : opsToEntries(r.state, ops, {
          deviceName,
          nextSeqNo: 1,
          localGameCount: (sheetId) => {
            const n = (counts.get(sheetId) ?? 0) + 1;
            counts.set(sheetId, n);
            return n;
          },
          toGroup,
          pending: [],
        });

  // Erneuter Beitritt: lokale Boegen dieser Gruppe, die der Server nicht kennt, nur abkoppeln.
  const onServer = new Set(
    snapshot.records.filter((x) => x.kind === 'sheet').map((x) => x.entityId),
  );
  const detach = allSheets.filter((s) => s.groupId === groupId && !onServer.has(s.id));

  for (const p of [...created, ...r.playersToCreate, ...r.playersToUpdate]) {
    await repositories.player().save(p);
  }
  for (const s of r.sheetsToSave) await repositories.rawGameSheet().save(s);
  for (const id of r.sheetsToDelete) await repositories.rawGameSheet().delete(id);
  for (const s of detach) await repositories.rawGameSheet().save({ ...s, groupId: null });
  await repositories.rawSheetGroup().save(r.group ?? baseGroup);

  // Erst der neue Ausgang, dann der alte weg: dessen Spiele sind oben neu eingereiht.
  const oldOutbox = await sync.loadOutbox(groupId);
  for (const e of entries) await sync.saveOutboxEntry(e);
  for (const e of oldOutbox) await sync.deleteOutboxEntry(e.id);
  await sync.saveGroup({
    ...r.state,
    uploadComplete: entries.length === 0,
    // Bei offener Frage reicht lastSeq nur bis vor den fragenden Eintrag (pausedRecords).
    lastSeq: r.question === null ? Math.max(r.state.lastSeq, snapshot.seq) : r.state.lastSeq,
  });

  return {
    changed: [...r.sheetsToSave.map((s) => s.id), ...r.sheetsToDelete, ...detach.map((s) => s.id)],
    notices: r.notices,
    alreadyJoined: false,
  };
}
