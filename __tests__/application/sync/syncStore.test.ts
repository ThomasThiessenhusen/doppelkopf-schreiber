import { repositories } from '@/application/stores/repositories';
import { setSyncApiForTest, useSyncStore } from '@/application/sync/syncStore';
import { SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';
import type { OutboxEntry } from '@/data/sync/syncState';
import { allGames } from '@/domain/models/gameSheet';
import {
  addEntry,
  baseState,
  fakeApi,
  mkGame,
  rec,
  resetSeq,
  result,
  setupRepos,
  sheetWith,
  type FakeApi,
} from './_syncFixtures';

let api: FakeApi;

beforeEach(async () => {
  resetSeq();
  await setupRepos();
  await repositories.syncState().saveGroup(baseState());
  api = fakeApi();
  setSyncApiForTest(api);
});

afterEach(() => {
  useSyncStore.getState().setFocus(null, 'background');
  jest.useRealTimers();
});

/** Zeitpunkte (ms seit Start) der Pull-Aufrufe. */
let times: number[] = [];
function pullTimes(start: number): number[] {
  return times.map((t) => t - start);
}

function recordPullTimes(): void {
  times = [];
  const orig = api.pullAll.getMockImplementation()!;
  api.pullAll.mockImplementation(async (k, a) => {
    times.push(Date.now());
    return orig(k, a);
  });
}

describe('syncStore Takt und Backoff', () => {
  test('Backoff verdoppelt bis 60 s und setzt nach Erfolg zurueck', async () => {
    jest.useFakeTimers();
    const start = Date.now();
    let fail = true;
    times = [];
    api.pullAll.mockImplementation(async (_k, after) => {
      times.push(Date.now());
      if (fail) throw new SyncOfflineError();
      return { seq: after, changes: [] };
    });

    useSyncStore.getState().setFocus('grp', 'sheetOpen');
    await jest.advanceTimersByTimeAsync(0);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('offline');
    await jest.advanceTimersByTimeAsync(3000 + 6000 + 12000 + 24000 + 48000 + 60000 + 60000);
    expect(pullTimes(start)).toEqual([0, 3000, 9000, 21000, 45000, 93000, 153000, 213000]);

    fail = false;
    await jest.advanceTimersByTimeAsync(60000);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('idle');
    expect(useSyncStore.getState().byGroup['grp']!.lastSyncAt).not.toBeNull();
    await jest.advanceTimersByTimeAsync(3000);
    expect(pullTimes(start).slice(-2)).toEqual([273000, 276000]);
  });

  test('Retry-After 30 verschiebt den naechsten Durchgang um 30 s', async () => {
    jest.useFakeTimers();
    const start = Date.now();
    recordPullTimes();
    api.pullAll.mockImplementationOnce(async () => {
      times.push(Date.now());
      throw new SyncHttpError(429, 'rate_limited', null, 30);
    });

    useSyncStore.getState().setFocus('grp', 'sheetOpen');
    await jest.advanceTimersByTimeAsync(29999);
    expect(pullTimes(start)).toEqual([0]);
    await jest.advanceTimersByTimeAsync(1);
    expect(pullTimes(start)).toEqual([0, 30000]);
  });

  test('ohne offenen Bogen im Vordergrund alle 60 s', async () => {
    jest.useFakeTimers();
    const start = Date.now();
    recordPullTimes();
    useSyncStore.getState().setFocus(null, 'foreground');
    await jest.advanceTimersByTimeAsync(120000);
    expect(pullTimes(start)).toEqual([0, 60000, 120000]);
  });

  test('im Hintergrund kein Durchgang', async () => {
    jest.useFakeTimers();
    useSyncStore.getState().setFocus('grp', 'sheetOpen');
    await jest.advanceTimersByTimeAsync(0);
    expect(api.pullAll).toHaveBeenCalledTimes(1);
    useSyncStore.getState().setFocus('grp', 'background');
    await jest.advanceTimersByTimeAsync(600000);
    expect(api.pullAll).toHaveBeenCalledTimes(1);
  });

  test('404 -> Status unshared, kein weiterer Durchgang', async () => {
    jest.useFakeTimers();
    api.pullAll.mockRejectedValueOnce(new SyncHttpError(404, 'not_found', null, null));
    useSyncStore.getState().setFocus('grp', 'sheetOpen');
    await jest.advanceTimersByTimeAsync(0);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('unshared');
    await jest.advanceTimersByTimeAsync(120000);
    expect(api.pullAll).toHaveBeenCalledTimes(1);
  });
});

describe('syncStore Entscheidungen', () => {
  async function numberTakenSetup(): Promise<{ first: OutboxEntry; follow: OutboxEntry }> {
    const g = mkGame();
    await repositories.rawGameSheet().save(sheetWith([g]));
    const first = addEntry(g, 1, 1);
    const fc = { ...first.change, clientChangeId: 'follow', expectedGameNumber: null };
    const follow: OutboxEntry = {
      ...first,
      id: 'follow',
      seqNo: 2,
      change: fc,
      chainedTo: first.id,
    };
    await repositories.syncState().saveOutboxEntry(first);
    await repositories.syncState().saveOutboxEntry(follow);
    api.push.mockImplementationOnce(async (_k, changes) => ({
      seq: 0,
      results: changes.map((c) => result(c, 'number_taken', null, 2)),
    }));
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.decisions.map((d) => d.id)).toEqual([first.id]);
    return { first, follow };
  }

  test('resolveNumberTaken append sendet beim naechsten Durchgang mit neuer clientChangeId', async () => {
    const { first } = await numberTakenSetup();

    await useSyncStore.getState().resolveNumberTaken(first.id, 'append');

    const sent = api.push.mock.calls.slice(1).flatMap((c) => c[1]);
    const add = sent.find(
      (c) => c.entityId === first.change.entityId && c.expectedGameNumber !== null,
    )!;
    expect(add.clientChangeId).not.toBe(first.id);
    expect(add.expectedGameNumber).toBe(2);
    // Folge-Eintrag haengt am neuen Eintrag und geht danach mit dessen Version raus (Ruling 7).
    const follow = sent.find((c) => c.clientChangeId === 'follow')!;
    expect(follow.baseVersion).toBe(1);
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    expect(useSyncStore.getState().byGroup['grp']!.decisions).toEqual([]);
  });

  test('resolveNumberTaken discard verwirft die Kette und das lokale Spiel', async () => {
    const { first } = await numberTakenSetup();

    await useSyncStore.getState().resolveNumberTaken(first.id, 'discard');

    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    const sheet = (await repositories.rawGameSheet().load('sh1'))!;
    expect([...allGames(sheet)]).toEqual([]);
    expect(api.push).toHaveBeenCalledTimes(1);
  });

  test('resolveVersionConflict resend sendet mit Server-Version und neuer clientChangeId', async () => {
    const g = mkGame();
    const upd = addEntry(g, 1, 1);
    const change = { ...upd.change, baseVersion: 1, expectedGameNumber: null };
    const e1: OutboxEntry = { ...upd, change };
    await repositories.syncState().saveOutboxEntry(e1);
    api.push.mockImplementationOnce(async (_k, changes) => ({
      seq: 0,
      results: changes.map((c) => result(c, 'version_conflict', 4)),
    }));
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.decisions).toHaveLength(1);

    await useSyncStore.getState().resolveVersionConflict(e1.id, 'resend');
    const resent = api.push.mock.calls[1]![1][0]!;
    expect(resent.baseVersion).toBe(4);
    expect(resent.clientChangeId).not.toBe(e1.id);
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
  });

  test('resolveVersionConflict takeServer entfernt Eintrag samt Folge-Eintraegen', async () => {
    const g = mkGame();
    const upd = addEntry(g, 1, 1);
    const e1: OutboxEntry = {
      ...upd,
      change: { ...upd.change, baseVersion: 1, expectedGameNumber: null },
    };
    const e2: OutboxEntry = {
      ...e1,
      id: 'e2',
      seqNo: 2,
      change: { ...e1.change, clientChangeId: 'e2', baseVersion: 0 },
      chainedTo: e1.id,
    };
    await repositories.syncState().saveOutboxEntry(e1);
    await repositories.syncState().saveOutboxEntry(e2);
    api.push.mockImplementationOnce(async (_k, changes) => ({
      seq: 0,
      results: changes.map((c) => result(c, 'version_conflict', 4)),
    }));
    await useSyncStore.getState().syncNow('grp');

    await useSyncStore.getState().resolveVersionConflict(e1.id, 'takeServer');

    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    expect(api.push).toHaveBeenCalledTimes(1);
  });

  test('answerQuestion link verknuepft und setzt den Abgleich fort', async () => {
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [
        rec('player', 'g7', 1, { playerName: 'Neu' }),
        rec('player', 'g8', 1, { playerName: 'Frida' }),
      ],
    });
    await repositories
      .player()
      .save({ id: 'lx', playerName: 'neu', firstName: null, lastName: null });
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.question).toMatchObject({ groupPlayerId: 'g7' });

    await useSyncStore.getState().answerQuestion('grp', { link: 'lx' });

    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.playerLinks['g7']).toEqual({ localPlayerId: 'lx', groupName: 'Neu' });
    expect(state.playerLinks['g8']).toBeDefined();
    expect(state.pausedRecords).toEqual([]);
    expect(useSyncStore.getState().byGroup['grp']!.question).toBeNull();
  });

  test('answerQuestion createNew legt einen lokalen Spieler an, belegter Name wird abgelehnt', async () => {
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [rec('player', 'g7', 1, { playerName: 'Spieler 1' })],
    });
    await useSyncStore.getState().syncNow('grp');

    await expect(
      useSyncStore.getState().answerQuestion('grp', { createNew: ' spieler 1 ' }),
    ).rejects.toThrow();
    await useSyncStore.getState().answerQuestion('grp', { createNew: 'Spieler 1 (Club)' });

    const state = (await repositories.syncState().loadGroup('grp'))!;
    const created = (await repositories.player().loadAll()).find(
      (p) => p.playerName === 'Spieler 1 (Club)',
    )!;
    expect(state.playerLinks['g7']).toEqual({ localPlayerId: created.id, groupName: 'Spieler 1' });
  });

  test('dismissNotice entfernt einen Hinweis', async () => {
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [rec('game', 'x', 1, {}, { sheetId: 'unbekannt' })],
    });
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.notices).toHaveLength(1);
    useSyncStore.getState().dismissNotice('grp', 0);
    expect(useSyncStore.getState().byGroup['grp']!.notices).toEqual([]);
  });
});
