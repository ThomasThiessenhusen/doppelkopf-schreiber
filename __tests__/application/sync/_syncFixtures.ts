import { _overrideRepositoriesForTest } from '@/application/stores/repositories';
import { gameToPayload, type IdMap } from '@/application/sync/payloads';
import { createLocalGameSheetRepository } from '@/data/repositories/gameSheetRepository';
import { createLocalPlayerRepository } from '@/data/repositories/playerRepository';
import { createLocalSettingsRepository } from '@/data/repositories/settingsRepository';
import { createLocalSheetGroupRepository } from '@/data/repositories/sheetGroupRepository';
import type { SyncApi } from '@/data/sync/syncApi';
import type {
  ChangeInput,
  ChangeRecord,
  ChangeResult,
  CreateGroupRequest,
  CreateGroupResponse,
  PushResponse,
} from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import { createLocalSyncStateRepository } from '@/data/sync/syncStateRepository';
import { createGame, WinnerSide, type Game } from '@/domain/models/game';
import { createGameSheet, type GameSheet } from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';
import { createInMemoryStorage } from '../../data/_inMemoryStorage';

export const IDS = ['l1', 'l2', 'l3', 'l4'];
export const toGroup: IdMap = new Map(IDS.map((l, i) => [l, `g${i + 1}`]));
export const PLAYERS: Player[] = IDS.map((id, i) => ({
  id,
  playerName: `Spieler ${i + 1}`,
  firstName: null,
  lastName: null,
}));

/** Frische In-Memory-Repositories inkl. der vier lokalen Spieler. */
export async function setupRepos(): Promise<void> {
  const storage = createInMemoryStorage();
  const player = createLocalPlayerRepository(storage);
  _overrideRepositoriesForTest({
    storage,
    player,
    gameSheet: createLocalGameSheetRepository(storage),
    sheetGroup: createLocalSheetGroupRepository(storage),
    settings: createLocalSettingsRepository(storage),
    syncState: createLocalSyncStateRepository(storage),
  });
  for (const p of PLAYERS) await player.save(p);
}

export function baseState(over: Partial<SharedGroupState> = {}): SharedGroupState {
  return {
    groupId: 'grp',
    groupKey: 'key',
    adminToken: null,
    lastSeq: 0,
    status: 'shared',
    versions: {},
    playerLinks: Object.fromEntries(
      IDS.map((l, i) => [`g${i + 1}`, { localPlayerId: l, groupName: `Spieler ${i + 1}` }]),
    ),
    gameOrder: {},
    pausedRecords: [],
    uploadComplete: true,
    pendingKey: null,
    serverCreated: true,
    ...over,
  };
}

export function mkGame(): Game {
  return createGame({
    rePlayerIds: ['l1', 'l2'],
    contraPlayerIds: ['l3', 'l4'],
    winner: WinnerSide.re,
    flagCodes: [],
    playedAt: new Date('2026-12-01T18:00:00.000Z'),
  });
}

export function sheetWith(games: Game[], id = 'sh1'): GameSheet {
  const s = createGameSheet({ players: PLAYERS, groupId: 'grp' });
  const rounds = [];
  for (let i = 0; i < games.length; i += 4) {
    rounds.push({ index: rounds.length, games: games.slice(i, i + 4) });
  }
  return { ...s, id, rounds, dirty: false };
}

let seq = 0;
export function resetSeq(n = 0): void {
  seq = n;
}

export function rec(
  kind: ChangeRecord['kind'],
  entityId: string,
  version: number,
  payload: unknown,
  extra: Partial<ChangeRecord> = {},
): ChangeRecord {
  seq += 1;
  return {
    seq,
    kind,
    entityId,
    sheetId: null,
    version,
    deleted: false,
    payload,
    deviceName: 'Tablet',
    at: '2026-12-02T10:00:00.000Z',
    ...extra,
  };
}

export function gameRec(g: Game, version = 1, sheetId = 'sh1'): ChangeRecord {
  return rec('game', g.id, version, gameToPayload(g, toGroup), { sheetId });
}

/** Ausgangseintrag fuer ein neues Spiel. */
export function addEntry(
  g: Game,
  seqNo: number,
  expected: number,
  over: Partial<OutboxEntry> = {},
): OutboxEntry {
  const id = `c-${g.id}`;
  return {
    id,
    groupId: 'grp',
    seqNo,
    change: {
      clientChangeId: id,
      kind: 'game',
      entityId: g.id,
      sheetId: 'sh1',
      baseVersion: 0,
      expectedGameNumber: expected,
      forceAppend: false,
      deleted: false,
      payload: gameToPayload(g, toGroup),
      deviceName: 'Handy',
    },
    decision: null,
    chainedTo: null,
    ...over,
  };
}

export function result(
  c: ChangeInput,
  status: ChangeResult['status'],
  version: number | null = 1,
  currentGameNumber: number | null = null,
): ChangeResult {
  return { clientChangeId: c.clientChangeId, status, seq: null, version, currentGameNumber };
}

export interface FakeApi extends SyncApi {
  push: jest.Mock<Promise<PushResponse>, [string, ChangeInput[]]>;
  pullAll: jest.Mock<Promise<{ seq: number; changes: ChangeRecord[] }>, [string, number]>;
  createGroup: jest.Mock<Promise<CreateGroupResponse>, [CreateGroupRequest]>;
  calls: string[];
}

/** Gefaelschte SyncApi: Push nimmt standardmaessig alles an (Version 1), Pull liefert nichts. */
export function fakeApi(): FakeApi {
  const calls: string[] = [];
  const push = jest.fn(async (_key: string, changes: ChangeInput[]): Promise<PushResponse> => {
    calls.push('push');
    return { seq: 0, results: changes.map((c) => result(c, 'applied', c.baseVersion + 1)) };
  });
  const pullAll = jest.fn(async (_key: string, after: number) => {
    calls.push('pull');
    return { seq: after, changes: [] as ChangeRecord[] };
  });
  return {
    calls,
    push,
    pullAll,
    createGroup: jest.fn(),
    rotate: jest.fn(),
    deleteGroup: jest.fn(),
  };
}
