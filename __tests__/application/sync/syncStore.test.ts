import { _overrideRepositoriesForTest, repositories } from '@/application/stores/repositories';
import { rebuildRounds } from '@/application/sync/payloads';
import { setSyncApiForTest, useSyncStore, withGroupLock } from '@/application/sync/syncStore';
import { SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';
import type { OutboxEntry } from '@/data/sync/syncState';
import { allGames } from '@/domain/models/gameSheet';
import {
  addEntry,
  baseState,
  fakeApi,
  gameRec,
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

  test('nicht angelegte Gruppe zeigt Status sharing und wird mit Backoff fortgesetzt', async () => {
    jest.useFakeTimers();
    await repositories.rawSheetGroup().save({
      id: 'grp',
      name: 'Stammtisch',
      type: 'season',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      updatedAt: new Date('2026-12-01T10:00:00.000Z'),
      dirty: false,
    });
    await repositories.settings().save({
      ...(await repositories.settings().load()),
      displayName: 'Anna',
    });
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await repositories
      .syncState()
      .saveGroup(
        baseState({ groupKey: 'a'.repeat(32), adminToken: 'b'.repeat(32), serverCreated: false }),
      );
    const start = Date.now();
    const times: number[] = [];
    let failing = 2;
    api.createGroup.mockImplementation(async (req) => {
      times.push(Date.now() - start);
      if (failing-- > 0) throw new SyncOfflineError();
      return { groupKey: req.groupKey, adminToken: req.adminToken, seq: req.initial.length };
    });

    useSyncStore.getState().setFocus('grp', 'sheetOpen');
    await jest.advanceTimersByTimeAsync(0);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('sharing');
    await jest.advanceTimersByTimeAsync(3000);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('sharing');
    await jest.advanceTimersByTimeAsync(6000);
    expect(times).toEqual([0, 3000, 9000]);
    expect((await repositories.syncState().loadGroup('grp'))!.serverCreated).toBe(true);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('idle');
    expect(api.push).toHaveBeenCalled();
  });

  test('beim Start wird ein abgebrochenes Teilen fortgesetzt', async () => {
    jest.useFakeTimers();
    await repositories.rawSheetGroup().save({
      id: 'grp',
      name: 'Stammtisch',
      type: 'season',
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
      updatedAt: new Date('2026-12-01T10:00:00.000Z'),
      dirty: false,
    });
    await repositories.settings().save({
      ...(await repositories.settings().load()),
      displayName: 'Anna',
    });
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await repositories
      .syncState()
      .saveGroup(
        baseState({ groupKey: 'a'.repeat(32), adminToken: 'b'.repeat(32), serverCreated: false }),
      );
    api.createGroup.mockImplementation(async (req) => ({
      groupKey: req.groupKey,
      adminToken: req.adminToken,
      seq: req.initial.length,
    }));
    useSyncStore.getState().setFocus(null, 'foreground');
    await jest.advanceTimersByTimeAsync(0);
    expect(api.createGroup).toHaveBeenCalledTimes(1);
    expect(api.createGroup.mock.calls[0]![0].groupKey).toBe('a'.repeat(32));
    expect((await repositories.syncState().loadGroup('grp'))!.serverCreated).toBe(true);
    expect(api.push).toHaveBeenCalled();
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

  test('discard entfernt erst das lokale Spiel, dann den Eintrag', async () => {
    const { first } = await numberTakenSetup();
    const inner = repositories.gameSheet();
    _overrideRepositoriesForTest({
      gameSheet: {
        ...inner,
        save: async () => {
          throw new Error('Speicher voll');
        },
      },
    });
    await expect(useSyncStore.getState().resolveNumberTaken(first.id, 'discard')).rejects.toThrow(
      'Speicher voll',
    );
    _overrideRepositoriesForTest({ gameSheet: inner });
    expect((await repositories.syncState().loadOutbox('grp')).map((e) => e.id)).toContain(first.id);
  });

  test('resolveRejected verwirft Eintrag samt Kette und entfernt das lokale Spiel', async () => {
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
    api.push.mockRejectedValueOnce(new SyncHttpError(400, 'invalid_change', 0, null));
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.decisions[0]!.decision).toEqual({
      kind: 'rejected',
      error: 'invalid_change',
    });

    await useSyncStore.getState().resolveRejected(first.id);

    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    expect([...allGames((await repositories.rawGameSheet().load('sh1'))!)]).toEqual([]);
    expect(useSyncStore.getState().byGroup['grp']!.decisions).toEqual([]);
  });

  test('Erfassung waehrend eines Durchgangs wird nicht ueberschrieben', async () => {
    const own = mkGame();
    const remote = mkGame();
    const local = mkGame();
    await repositories.rawGameSheet().save(sheetWith([own]));
    await repositories
      .syncState()
      .saveGroup(baseState({ gameOrder: { sh1: [own.id] }, versions: { [`game:${own.id}`]: 1 } }));
    api.pullAll.mockResolvedValueOnce({ seq: 1, changes: [gameRec(remote)] });
    const inner = repositories.player();
    let capture: Promise<void> | null = null;
    _overrideRepositoriesForTest({
      player: {
        ...inner,
        loadAll: async () => {
          // Erfassung mitten im Eingang: nach dem Laden der Boegen, vor dem Speichern.
          capture ??= withGroupLock('grp', async () => {
            const s = (await repositories.rawGameSheet().load('sh1'))!;
            await repositories
              .rawGameSheet()
              .save({ ...s, rounds: rebuildRounds([...allGames(s), local], 4) });
          });
          return inner.loadAll();
        },
      },
    });

    await useSyncStore.getState().syncNow('grp');
    await capture;
    _overrideRepositoriesForTest({ player: inner });

    const sheet = (await repositories.rawGameSheet().load('sh1'))!;
    expect([...allGames(sheet)].map((x) => x.id)).toEqual([own.id, remote.id, local.id]);
  });

  test('answerQuestion waehrend laufendem Durchgang geht nicht verloren', async () => {
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [rec('player', 'g7', 1, { playerName: 'Spieler 1' })],
    });
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.question).not.toBeNull();
    const g = mkGame();
    await repositories.syncState().saveOutboxEntry(addEntry(g, 1, 1));
    let release: (() => void) | null = null;
    api.push.mockImplementationOnce(async (_k, changes) => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { seq: 1, results: changes.map((c) => result(c, 'applied', 1)) };
    });

    const pass = useSyncStore.getState().syncNow('grp');
    for (let i = 0; i < 100 && release === null; i++) await new Promise((r) => setImmediate(r));
    const answer = useSyncStore.getState().answerQuestion('grp', { createNew: 'Spieler 1 (Club)' });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    release!();
    await pass;
    await answer;

    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.playerLinks['g7']).toBeDefined();
    expect(state.versions[`game:${g.id}`]).toBe(1);
    expect(state.pausedRecords).toEqual([]);
    expect(useSyncStore.getState().byGroup['grp']!.question).toBeNull();
  });

  test('unerwarteter Fehler erzeugt syncError-Notice', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const inner = repositories.syncState();
    _overrideRepositoriesForTest({
      syncState: {
        ...inner,
        loadOutbox: async () => {
          throw new Error('Speicher kaputt');
        },
      },
    });
    await useSyncStore.getState().syncNow('grp');
    _overrideRepositoriesForTest({ syncState: inner });

    const v = useSyncStore.getState().byGroup['grp']!;
    expect(v.status).toBe('offline');
    expect(v.notices).toEqual([
      { kind: 'syncError', text: expect.stringContaining('Speicher kaputt') },
    ]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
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
