import { _overrideRepositoriesForTest, repositories } from '@/application/stores/repositories';
import { runSync } from '@/application/sync/syncRunner';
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
} from './_syncFixtures';

beforeEach(async () => {
  resetSeq();
  await setupRepos();
});

async function outbox(): Promise<readonly OutboxEntry[]> {
  return repositories.syncState().loadOutbox('grp');
}

describe('runSync', () => {
  test('runSync sendet Ausgang vor dem Pull', async () => {
    const g = mkGame();
    await repositories.rawGameSheet().save(sheetWith([g]));
    await repositories.syncState().saveGroup(baseState());
    await repositories.syncState().saveOutboxEntry(addEntry(g, 1, 1));
    const api = fakeApi();
    // Das Echo des eigenen Spiels reiht es in gameOrder ein (Ruling 32 (3)).
    api.pullAll.mockImplementationOnce(async () => {
      api.calls.push('pull');
      return { seq: 1, changes: [gameRec(g, 1)] };
    });

    const r = await runSync('grp', api);

    expect(r).toEqual({
      kind: 'ok',
      notices: [],
      question: null,
      decisions: [],
      changedSheetIds: ['sh1'],
      more: false,
    });
    expect(api.calls).toEqual(['push', 'pull']);
    expect(api.push.mock.calls[0]![1].map((c) => c.entityId)).toEqual([g.id]);
    expect(await outbox()).toEqual([]);
    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.versions[`game:${g.id}`]).toBe(1);
    expect(state.gameOrder['sh1']).toEqual([g.id]);
  });

  test('Geraetename aus den Einstellungen ersetzt einen leeren deviceName', async () => {
    const g = mkGame();
    await repositories.settings().save({
      ...(await repositories.settings().load()),
      displayName: 'Anna',
    });
    await repositories.syncState().saveGroup(baseState());
    const e = addEntry(g, 1, 1);
    await repositories
      .syncState()
      .saveOutboxEntry({ ...e, change: { ...e.change, deviceName: '' } });
    const api = fakeApi();
    await runSync('grp', api);
    expect(api.push.mock.calls[0]![1][0]!.deviceName).toBe('Anna');
  });

  test('404 -> unshared not_found, lokale Daten bleiben', async () => {
    const g = mkGame();
    const sheet = sheetWith([g]);
    await repositories.rawGameSheet().save(sheet);
    await repositories.syncState().saveGroup(baseState());
    await repositories.syncState().saveOutboxEntry(addEntry(g, 1, 1));
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncHttpError(404, 'not_found', null, null));

    const r = await runSync('grp', api);

    expect(r).toEqual({ kind: 'unshared', reason: 'not_found' });
    expect((await repositories.syncState().loadGroup('grp'))!.status).toBe('unshared');
    expect(await outbox()).toHaveLength(1);
    expect(
      [...allGames((await repositories.rawGameSheet().load('sh1'))!)].map((x) => x.id),
    ).toEqual([g.id]);
  });

  test('410 beim Pull -> unshared gone', async () => {
    await repositories.syncState().saveGroup(baseState());
    const api = fakeApi();
    api.pullAll.mockRejectedValueOnce(new SyncHttpError(410, 'gone', null, null));
    expect(await runSync('grp', api)).toEqual({ kind: 'unshared', reason: 'gone' });
    expect((await repositories.syncState().loadGroup('grp'))!.status).toBe('unshared');
  });

  test('SyncOfflineError -> offline, Ausgang unveraendert', async () => {
    const g = mkGame();
    await repositories.syncState().saveGroup(baseState());
    const entry = addEntry(g, 1, 1);
    await repositories.syncState().saveOutboxEntry(entry);
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncOfflineError());

    expect(await runSync('grp', api)).toEqual({ kind: 'offline' });
    expect(await outbox()).toEqual([entry]);
    expect(api.pullAll).not.toHaveBeenCalled();
  });

  test('429 -> retryAfter mit Sekunden aus Retry-After', async () => {
    await repositories.syncState().saveGroup(baseState());
    const api = fakeApi();
    api.pullAll.mockRejectedValueOnce(new SyncHttpError(429, 'rate_limited', null, 30));
    expect(await runSync('grp', api)).toEqual({ kind: 'retryAfter', seconds: 30 });
  });

  test('number_taken -> Entscheidung, kein Endlos-Senden', async () => {
    const g = mkGame();
    await repositories.syncState().saveGroup(baseState());
    await repositories.syncState().saveOutboxEntry(addEntry(g, 1, 1));
    const api = fakeApi();
    api.push.mockImplementation(async (_k, changes) => ({
      seq: 0,
      results: changes.map((c) => result(c, 'number_taken', null, 2)),
    }));

    const r = await runSync('grp', api);

    expect(api.push).toHaveBeenCalledTimes(1);
    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(r.decisions).toHaveLength(1);
    expect(r.decisions[0]!.decision).toEqual({
      kind: 'numberTaken',
      currentGameNumber: 2,
      byDevice: null,
    });
  });

  test('Folge-Eintrag, der waehrend des Pushs entsteht, wird frisch gelesen und gesendet (Ruling 7)', async () => {
    const g = mkGame();
    await repositories.syncState().saveGroup(baseState());
    const first = addEntry(g, 1, 1);
    await repositories.syncState().saveOutboxEntry(first);
    const follow: OutboxEntry = {
      ...addEntry(g, 2, 1),
      id: 'follow',
      change: { ...addEntry(g, 2, 1).change, clientChangeId: 'follow', expectedGameNumber: null },
      chainedTo: first.id,
    };
    const api = fakeApi();
    api.push.mockImplementationOnce(async (_k, changes) => {
      // Erfassung waehrend der laufenden Anfrage
      await repositories.syncState().saveOutboxEntry(follow);
      return { seq: 1, results: changes.map((c) => result(c, 'applied', 1)) };
    });

    await runSync('grp', api);

    expect(api.push).toHaveBeenCalledTimes(2);
    const second = api.push.mock.calls[1]![1];
    expect(second.map((c) => c.clientChangeId)).toEqual(['follow']);
    expect(second[0]!.baseVersion).toBe(1);
    expect(await outbox()).toEqual([]);
  });

  test('Pull legt Spiele ueber das innere Repository an, offene lokale Spiele bleiben dahinter', async () => {
    const own = mkGame();
    const remote = mkGame();
    const pending = mkGame();
    await repositories.rawGameSheet().save(sheetWith([own, pending]));
    await repositories
      .syncState()
      .saveGroup(baseState({ gameOrder: { sh1: [own.id] }, versions: { [`game:${own.id}`]: 1 } }));
    const api = fakeApi();
    api.pullAll.mockResolvedValueOnce({ seq: 1, changes: [gameRec(remote)] });

    const r = await runSync('grp', api);

    expect(r.kind).toBe('ok');
    const sheet = (await repositories.rawGameSheet().load('sh1'))!;
    expect([...allGames(sheet)].map((x) => x.id)).toEqual([own.id, remote.id, pending.id]);
    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.lastSeq).toBe(1);
    expect(api.pullAll).toHaveBeenCalledWith('key', 0);
  });

  test('neuer Gruppen-Spieler wird angelegt, Platzhalter-Umbenennung gespeichert (Ruling 12)', async () => {
    await repositories.player().save({
      id: 'ph',
      playerName: 'Unbekannt (g9abcd)',
      firstName: null,
      lastName: null,
    });
    await repositories.syncState().saveGroup(
      baseState({
        playerLinks: {
          ...baseState().playerLinks,
          g9abcdef: { localPlayerId: 'ph', groupName: 'Unbekannt (g9abcd)' },
        },
      }),
    );
    const api = fakeApi();
    api.pullAll.mockResolvedValueOnce({
      seq: 2,
      changes: [
        rec('player', 'g9abcdef', 1, { playerName: 'Zora' }),
        rec('player', 'g10', 1, { playerName: 'Yann' }),
      ],
    });

    await runSync('grp', api);

    const players = await repositories.player().loadAll();
    expect(players.find((p) => p.id === 'ph')!.playerName).toBe('Zora');
    const yann = players.find((p) => p.playerName === 'Yann')!;
    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.playerLinks['g10']).toEqual({ localPlayerId: yann.id, groupName: 'Yann' });
  });

  test('400 mit index markiert den Eintrag als abgelehnt und sendet die anderen', async () => {
    const a = mkGame();
    const b = mkGame();
    await repositories.syncState().saveGroup(baseState());
    const ea = addEntry(a, 1, 1);
    const eb0 = addEntry(b, 2, 1);
    const eb: OutboxEntry = { ...eb0, change: { ...eb0.change, sheetId: 'sh2' } };
    await repositories.syncState().saveOutboxEntry(ea);
    await repositories.syncState().saveOutboxEntry(eb);
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncHttpError(400, 'invalid_change', 1, null));

    const r = await runSync('grp', api);

    if (r.kind !== 'ok') throw new Error(r.kind);
    expect(api.push).toHaveBeenCalledTimes(2);
    expect(api.push.mock.calls[1]![1].map((c) => c.clientChangeId)).toEqual([ea.id]);
    expect(api.pullAll).toHaveBeenCalledTimes(1);
    const left = await outbox();
    expect(left.map((e) => e.id)).toEqual([eb.id]);
    expect(left[0]!.decision).toEqual({ kind: 'rejected', error: 'invalid_change' });
    expect(r.decisions.map((d) => d.id)).toEqual([eb.id]);
    expect(r.notices.map((n) => n.kind)).toEqual(['changeRejected']);
  });

  test('413 mit index blockiert den Pull nicht', async () => {
    const a = mkGame();
    const remote = mkGame();
    await repositories.rawGameSheet().save(sheetWith([]));
    await repositories.syncState().saveGroup(baseState());
    await repositories.syncState().saveOutboxEntry(addEntry(a, 1, 1));
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncHttpError(413, 'limit_exceeded', 0, null));
    api.pullAll.mockResolvedValueOnce({ seq: 1, changes: [gameRec(remote)] });

    const r = await runSync('grp', api);

    expect(r.kind).toBe('ok');
    expect(api.push).toHaveBeenCalledTimes(1);
    expect((await outbox())[0]!.decision).toEqual({ kind: 'rejected', error: 'limit_exceeded' });
    expect((await repositories.syncState().loadGroup('grp'))!.gameOrder['sh1']).toEqual([
      remote.id,
    ]);
  });

  test('sonstiger HTTP-Fehler beim Senden: Ausgang bleibt, gelesen wird trotzdem', async () => {
    const a = mkGame();
    await repositories.syncState().saveGroup(baseState());
    const ea = addEntry(a, 1, 1);
    await repositories.syncState().saveOutboxEntry(ea);
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncHttpError(500, 'internal', null, null));

    const r = await runSync('grp', api);

    expect(r.kind).toBe('ok');
    expect(api.push).toHaveBeenCalledTimes(1);
    expect(api.pullAll).toHaveBeenCalledTimes(1);
    expect(await outbox()).toEqual([ea]);
  });

  test.each([
    ['vor', false],
    ['nach', true],
  ])(
    'Absturz %s dem State-Speichern in pushOutbox verliert keine gameOrder-Position',
    async (_l, writes) => {
      const g = mkGame();
      await repositories.rawGameSheet().save(sheetWith([g]));
      await repositories.syncState().saveGroup(baseState());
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
      const inner = repositories.syncState();
      let calls = 0;
      // Absturz beim ersten State-Speichern nach der Push-Antwort (vor bzw. nach dem Schreiben):
      // Ausgang darf erst danach geaendert werden, sonst fehlt das Spiel in gameOrder.
      const crashing = {
        ...inner,
        saveGroup: async (s: Parameters<typeof inner.saveGroup>[0]) => {
          if (++calls === 1) {
            if (writes) await inner.saveGroup(s);
            throw new Error('Absturz');
          }
          await inner.saveGroup(s);
        },
      };
      _overrideRepositoriesForTest({ syncState: crashing });
      const api = fakeApi();
      await expect(runSync('grp', api)).rejects.toThrow('Absturz');

      _overrideRepositoriesForTest({ syncState: inner });
      api.push.mockImplementation(async (_k, changes) => ({
        seq: 1,
        results: changes.map((c) =>
          result(
            c,
            c.clientChangeId === first.id ? 'duplicate' : 'applied',
            c.clientChangeId === first.id ? 1 : 2,
          ),
        ),
      }));
      // Echos beider Aenderungen: das Spiel wird beim Lesen eingereiht (Ruling 32 (3)).
      api.pullAll.mockResolvedValueOnce({ seq: 2, changes: [gameRec(g, 1), gameRec(g, 2)] });
      await runSync('grp', api);

      const state = (await repositories.syncState().loadGroup('grp'))!;
      expect(state.gameOrder['sh1']).toEqual([g.id]);
      expect(api.push.mock.calls.at(-1)![1][0]!.baseVersion).toBe(1);
      expect(await outbox()).toEqual([]);
    },
  );

  test('Gruppe noch nicht angelegt (serverCreated false) -> kein Push, kein Pull', async () => {
    await repositories.syncState().saveGroup(baseState({ serverCreated: false }));
    await repositories.syncState().saveOutboxEntry(addEntry(mkGame(), 1, 1));
    const api = fakeApi();
    const r = await runSync('grp', api);
    expect(r.kind).toBe('ok');
    expect(api.calls).toEqual([]);
    expect(await outbox()).toHaveLength(1);
  });

  test('uploadComplete wird true, sobald der Ausgang leer ist', async () => {
    const g = mkGame();
    await repositories.rawGameSheet().save(sheetWith([g]));
    await repositories.syncState().saveGroup(baseState({ uploadComplete: false }));
    await repositories.syncState().saveOutboxEntry(addEntry(g, 1, 1));
    const api = fakeApi();
    api.push.mockRejectedValueOnce(new SyncOfflineError());
    await runSync('grp', api);
    expect((await repositories.syncState().loadGroup('grp'))!.uploadComplete).toBe(false);
    await runSync('grp', api);
    expect((await repositories.syncState().loadGroup('grp'))!.uploadComplete).toBe(true);
  });

  test('offene Spielerfrage: Durchgang haelt an, solange sie offen ist kein Pull', async () => {
    await repositories.syncState().saveGroup(baseState());
    const api = fakeApi();
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [rec('player', 'g7', 1, { playerName: 'spieler 1' })],
    });

    const r1 = await runSync('grp', api);
    if (r1.kind !== 'ok') throw new Error(r1.kind);
    expect(r1.question).toEqual({
      kind: 'newGroupPlayer',
      groupPlayerId: 'g7',
      groupName: 'spieler 1',
      sameNameLocalId: 'l1',
    });
    expect((await repositories.syncState().loadGroup('grp'))!.pausedRecords).toHaveLength(1);

    const r2 = await runSync('grp', api);
    if (r2.kind !== 'ok') throw new Error(r2.kind);
    expect(r2.question).not.toBeNull();
    expect(api.pullAll).toHaveBeenCalledTimes(1);
  });
});
