import { repositories } from '@/application/stores/repositories';
import { applyRemote, type LocalView } from '@/application/sync/applyRemote';
import { withGroupLock } from '@/application/sync/groupLock';
import { emitSheetsChanged } from '@/application/sync/sheetEvents';
import { useSyncStore } from '@/application/sync/syncStore';
import type { SyncApi } from '@/data/sync/syncApi';
import type { ChangeRecord } from '@/data/sync/syncApiTypes';
import type { PlayerLink, SharedGroupState } from '@/data/sync/syncState';
import type { GameSheet } from '@/domain/models/gameSheet';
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
const KEY_IN_TEXT_RE = /(?:\/g\/|#join=)([0-9a-f]{32})(?![0-9a-f])/i;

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
    .filter((r) => !r.deleted)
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

/**
 * Tritt einer Gruppe bei (Ruling 21): bestaetigte Verknuepfungen -> `applyRemote` mit dem ganzen
 * Server-Stand -> Speichern ueber die inneren Repositories im Gruppen-Lock. Andere lokale Gruppen
 * und Boegen bleiben unberuehrt. Existiert die Gruppen-ID lokal schon, ersetzt der Server-Stand
 * ihren Stand; lokale Boegen, die nicht auf dem Server sind, werden nur abgekoppelt. Danach
 * startet ein normaler Abgleich. Liefert die Gruppen-ID.
 */
export async function applyJoin(snapshot: JoinSnapshot, decisions: JoinDecisions): Promise<string> {
  const groupRec = latest(snapshot.records, 'group').find((r) => !r.deleted);
  if (groupRec === undefined) throw new JoinSnapshotError('Der Server-Stand enthaelt keine Gruppe');
  const groupId = groupRec.entityId;

  const name = (await repositories.settings().load()).displayName;
  if (name === null || name.trim() === '') throw new NoDisplayNameError();

  const changed = await withGroupLock(groupId, () => joinLocked(snapshot, decisions, groupRec));
  emitSheetsChanged(changed);
  void useSyncStore.getState().syncNow(groupId);
  return groupId;
}

async function joinLocked(
  snapshot: JoinSnapshot,
  decisions: JoinDecisions,
  groupRec: ChangeRecord,
): Promise<string[]> {
  const groupId = groupRec.entityId;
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
    const keptId = r.deleted ? str(r.payload, 'mergedInto') : null;
    const kept = keptId === null ? undefined : links[keptId];
    if (keptId !== null && kept !== undefined && !Object.hasOwn(links, r.entityId)) {
      links[r.entityId] = { ...kept, aliasOf: keptId };
    }
  }

  const allSheets = await repositories.rawGameSheet().loadAll();
  const existingGroup = await repositories.rawSheetGroup().load(groupId);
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
    adminToken: null,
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
  const view: LocalView = {
    sheets: new Map<string, GameSheet>(allSheets.map((s) => [s.id, s])),
    players: [...localPlayers, ...created],
    pendingGames: new Map(),
    group: baseGroup,
  };
  const r = applyRemote(state, snapshot.records, view);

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

  const sync = repositories.syncState();
  // Ein frueherer Stand dieser Gruppe (erneuter Beitritt) hat keinen gueltigen Ausgang mehr.
  for (const e of await sync.loadOutbox(groupId)) await sync.deleteOutboxEntry(e.id);
  await sync.saveGroup({
    ...r.state,
    // Bei offener Frage reicht lastSeq nur bis vor den fragenden Eintrag (pausedRecords).
    lastSeq: r.question === null ? Math.max(r.state.lastSeq, snapshot.seq) : r.state.lastSeq,
  });

  return [...r.sheetsToSave.map((s) => s.id), ...r.sheetsToDelete, ...detach.map((s) => s.id)];
}
