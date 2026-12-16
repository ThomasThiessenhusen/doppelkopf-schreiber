/**
 * Abschluss-Review (Ruling 32): Resend schreibt lokal zurueck, Spielreihenfolge nach Server,
 * Antwort auf zusammengefuehrte Spieler, Lock-Freigabe zwischen Push-Runden, "Nicht mehr teilen",
 * typisierte Fehler fuer erledigte Eintraege, Rueckfrage beim Entfernen geteilter Boegen.
 */
import { repositories } from '@/application/stores/repositories';
import { applyRemote, type LocalView } from '@/application/sync/applyRemote';
import { applyJoin, type JoinSnapshot } from '@/application/sync/joinGroup';
import { applyPushResults } from '@/application/sync/outbox';
import { groupToPayload, sheetToPayload, sheetWithGames } from '@/application/sync/payloads';
import { EntryGoneError, NoOpenQuestionError } from '@/application/sync/syncErrors';
import { runSync } from '@/application/sync/syncRunner';
import {
  removalReachesOthers,
  setSyncApiForTest,
  subscribeSheetsChanged,
  useSyncStore,
  withGroupLock,
} from '@/application/sync/syncStore';
import type { ChangeRecord } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import { createGame, WinnerSide, type Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { createSubmitGuard } from '@/presentation/screens/addGame/submitGuard';
import {
  addEntry,
  baseState,
  fakeApi,
  gameRec,
  mkGame,
  PLAYERS,
  rec,
  resetSeq,
  result,
  setupRepos,
  sheetWith,
  toGroup,
  type FakeApi,
} from './_syncFixtures';

const GROUP: SheetGroup = {
  id: 'grp',
  name: 'Stammtisch',
  type: GroupType.season,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  dirty: false,
};

let api: FakeApi;

beforeEach(async () => {
  resetSeq();
  await setupRepos();
  await repositories.settings().save({
    ...(await repositories.settings().load()),
    displayName: 'Anna',
  });
  await repositories.syncState().saveGroup(baseState());
  api = fakeApi();
  setSyncApiForTest(api);
});

afterEach(() => {
  useSyncStore.getState().setFocus(null, 'background');
});

/** Ausgangseintrag fuer eine Aenderung an einem bestehenden Spiel. */
function updateEntry(g: Game, baseVersion: number): OutboxEntry {
  const e = addEntry(g, 1, 1);
  return { ...e, change: { ...e.change, baseVersion, expectedGameNumber: null } };
}

describe('(2) resolveVersionConflict resend', () => {
  test('schreibt den eigenen Stand lokal zurueck, nachdem der Pull ihn ueberschrieben hat', async () => {
    const g = mkGame();
    const own: Game = { ...g, winner: WinnerSide.contra };
    const foreign: Game = { ...g, rePlayerIds: ['l1', 'l3'], contraPlayerIds: ['l2', 'l4'] };
    await repositories.rawGameSheet().save(sheetWith([own]));
    await repositories
      .syncState()
      .saveGroup(baseState({ gameOrder: { sh1: [g.id] }, versions: { [`game:${g.id}`]: 1 } }));
    const entry = updateEntry(own, 1);
    await repositories.syncState().saveOutboxEntry(entry);
    api.push.mockImplementationOnce(async (_k, changes) => ({
      seq: 1,
      results: changes.map((c) => result(c, 'version_conflict', 2)),
    }));
    api.pullAll.mockResolvedValueOnce({ seq: 1, changes: [gameRec(foreign, 2)] });
    await useSyncStore.getState().syncNow('grp');
    const shown = [...allGames((await repositories.rawGameSheet().load('sh1'))!)][0]!;
    expect(shown.rePlayerIds).toEqual(['l1', 'l3']);

    const changed: string[][] = [];
    const unsubscribe = subscribeSheetsChanged((ids) => changed.push([...ids]));
    await useSyncStore.getState().resolveVersionConflict(entry.id, 'resend');
    unsubscribe();

    const after = [...allGames((await repositories.rawGameSheet().load('sh1'))!)];
    expect(after.map((x) => x.id)).toEqual([g.id]);
    expect(after[0]!.rePlayerIds).toEqual(['l1', 'l2']);
    expect(after[0]!.winner).toBe(WinnerSide.contra);
    expect(changed.flat()).toContain('sh1');
    const sent = api.push.mock.calls[1]![1][0]!;
    expect(sent.baseVersion).toBe(2);
  });
});

describe('(3) Spielreihenfolge folgt dem Server (ABA)', () => {
  /** Lokale Sicht wie loadLocalView (Ruling 14): offene Spiele = nicht in gameOrder. */
  function view(sheet: GameSheet, state: SharedGroupState): LocalView {
    const order = new Set(state.gameOrder[sheet.id] ?? []);
    return {
      sheets: new Map([[sheet.id, sheet]]),
      players: PLAYERS,
      pendingGames: new Map([[sheet.id, [...allGames(sheet)].filter((x) => !order.has(x.id))]]),
      group: null,
    };
  }

  function deleteEntry(g: Game, baseVersion: number): OutboxEntry {
    const e = updateEntry(g, baseVersion);
    return {
      ...e,
      id: `d-${g.id}`,
      change: { ...e.change, clientChangeId: `d-${g.id}`, deleted: true, payload: null },
    };
  }

  test('B loescht k und fuegt X an, A fuegt Y mit derselben Nummer an: beide zeigen a, X, Y', () => {
    const a = mkGame();
    const k = mkGame();
    const x = mkGame();
    const y = mkGame();
    const known = baseState({
      gameOrder: { sh1: [a.id, k.id] },
      versions: { [`game:${a.id}`]: 1, [`game:${k.id}`]: 1 },
    });
    // Server-Log nach beiden Pushes: B loescht k, B fuegt X an, A fuegt Y an.
    const delK: ChangeRecord = rec('game', k.id, 2, null, { sheetId: 'sh1', deleted: true });
    const addX = gameRec(x, 1);
    const addY = gameRec(y, 1);

    // Geraet A: a, k lokal bekannt, Y neu (Erwartung 3 = lokale Anzahl).
    const yEntry = addEntry(y, 1, 3);
    const pushedA = applyPushResults(
      known,
      [yEntry],
      { seq: 3, results: [result(yEntry.change, 'applied', 1)] },
      [],
    );
    const sheetA = sheetWith([a, k, y]);
    const pulledA = applyRemote(pushedA.state, [delK, addX, addY], view(sheetA, pushedA.state));
    expect(pulledA.state.gameOrder['sh1']).toEqual([a.id, x.id, y.id]);
    expect([...allGames(pulledA.sheetsToSave[0]!)].map((g) => g.id)).toEqual([a.id, x.id, y.id]);

    // Geraet B: k lokal geloescht, X neu.
    const kEntry = deleteEntry(k, 1);
    const xEntry = { ...addEntry(x, 2, 2) };
    const pushedB = applyPushResults(
      known,
      [kEntry, xEntry],
      {
        seq: 2,
        results: [result(kEntry.change, 'applied', 2), result(xEntry.change, 'applied', 1)],
      },
      [],
    );
    const sheetB = sheetWith([a, x]);
    const pulledB = applyRemote(pushedB.state, [delK, addX, addY], view(sheetB, pushedB.state));
    expect(pulledB.state.gameOrder['sh1']).toEqual([a.id, x.id, y.id]);
    expect([...allGames(pulledB.sheetsToSave[0]!)].map((g) => g.id)).toEqual([a.id, x.id, y.id]);
  });

  test('eigenes bestaetigtes Spiel bleibt bis zum Echo offen und wird dann eingereiht', () => {
    const a = mkGame();
    const y = mkGame();
    const known = baseState({ gameOrder: { sh1: [a.id] }, versions: { [`game:${a.id}`]: 1 } });
    const yEntry = addEntry(y, 1, 2);
    const pushed = applyPushResults(
      known,
      [yEntry],
      { seq: 2, results: [result(yEntry.change, 'applied', 1)] },
      [],
    );
    expect(pushed.state.gameOrder['sh1']).toEqual([a.id]);
    expect(pushed.state.versions[`game:${y.id}`]).toBe(1);

    const pulled = applyRemote(pushed.state, [gameRec(y, 1)], view(sheetWith([a, y]), pushed.state));
    expect(pulled.state.gameOrder['sh1']).toEqual([a.id, y.id]);
    expect(pulled.notices).toEqual([]);
  });
});

describe('(4) answerQuestion mergeTo', () => {
  test('mergeTo des anderen lokalen Spielers schreibt die Boegen um; danach laesst sich speichern', async () => {
    await repositories
      .player()
      .save({ id: 'l5', playerName: 'Fuenf', firstName: null, lastName: null });
    const state = baseState();
    await repositories.syncState().saveGroup({
      ...state,
      playerLinks: { ...state.playerLinks, g5: { localPlayerId: 'l5', groupName: 'Fuenf' } },
    });
    // Die Zusammenfuehr-Updates des anderen Geraets sind schon da: der Bogen nennt l1 (= g1).
    const g = mkGame();
    await repositories.rawGameSheet().save(sheetWith([g]));
    api.pullAll.mockResolvedValueOnce({
      seq: 1,
      changes: [rec('player', 'g5', 2, { mergedInto: 'g1' }, { deleted: true })],
    });
    await useSyncStore.getState().syncNow('grp');
    expect(useSyncStore.getState().byGroup['grp']!.question).toMatchObject({
      kind: 'mergedGroupPlayers',
      localA: 'l1',
      localB: 'l5',
    });

    await useSyncStore.getState().answerQuestion('grp', { mergeTo: 'l5' });

    const sheet = (await repositories.rawGameSheet().load('sh1'))!;
    expect(sheet.playerIds).toEqual(['l5', 'l2', 'l3', 'l4']);
    expect([...allGames(sheet)][0]!.rePlayerIds).toEqual(['l5', 'l2']);
    const links = (await repositories.syncState().loadGroup('grp'))!.playerLinks;
    expect(links['g1']!.localPlayerId).toBe('l5');
    expect(links['g5']).toMatchObject({ localPlayerId: 'l5', aliasOf: 'g1' });

    // Folgendes Speichern (neues Spiel mit l5) scheitert nicht an NameTakenError.
    const next = createGame({
      rePlayerIds: ['l5', 'l2'],
      contraPlayerIds: ['l3', 'l4'],
      winner: WinnerSide.re,
      flagCodes: [],
      playedAt: new Date('2026-12-01T19:00:00.000Z'),
    });
    await expect(
      repositories.gameSheet().saveEdit(sheet, sheetWithGames(sheet, [...allGames(sheet), next])),
    ).resolves.toBeDefined();
    await useSyncStore.getState().syncNow('grp');
    const sent = api.push.mock.calls.flatMap((c) => c[1]).find((c) => c.entityId === next.id)!;
    expect((sent.payload as { rePlayerIds: string[] }).rePlayerIds).toEqual(['g1', 'g2']);
  });
});

describe('(5) Lock und Push-Runden', () => {
  async function sevenAdds(): Promise<void> {
    const games = Array.from({ length: 7 }, () => mkGame());
    await repositories.rawGameSheet().save(sheetWith(games));
    for (const [i, g] of games.entries()) {
      await repositories.syncState().saveOutboxEntry(addEntry(g, i + 1, i + 1));
    }
  }

  test('runSync sendet hoechstens 5 Runden und meldet, dass noch etwas aussteht', async () => {
    await sevenAdds();
    const r = await runSync('grp', api);
    expect(api.push).toHaveBeenCalledTimes(5);
    expect(r).toMatchObject({ kind: 'ok', more: true });
    expect(await repositories.syncState().loadOutbox('grp')).toHaveLength(2);
  });

  test('syncNow setzt sofort fort und gibt den Lock zwischen den Durchgaengen frei', async () => {
    await sevenAdds();
    const order: string[] = [];
    let waiting: Promise<void> | null = null;
    api.push.mockImplementation(async (_k, changes) => {
      order.push('push');
      waiting ??= withGroupLock('grp', async () => {
        order.push('lock');
      });
      return { seq: 0, results: changes.map((c) => result(c, 'applied', c.baseVersion + 1)) };
    });
    await useSyncStore.getState().syncNow('grp');
    await waiting;
    expect(order).toEqual(['push', 'push', 'push', 'push', 'push', 'lock', 'push', 'push']);
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
  });

  test('Submit-Sperre: zweiter Aufruf waehrend des ersten wird ignoriert', async () => {
    const guard = createSubmitGuard();
    let calls = 0;
    let release: () => void = () => undefined;
    const fn = async (): Promise<void> => {
      calls += 1;
      await new Promise<void>((r) => {
        release = r;
      });
    };
    const first = guard(fn);
    await guard(fn);
    expect(calls).toBe(1);
    release();
    await first;
    const third = guard(fn);
    expect(calls).toBe(2);
    release();
    await third;
  });
});

describe('(6) Nicht mehr teilen', () => {
  const KEY = '0123456789abcdef0123456789abcdef';

  function snapshot(): JoinSnapshot {
    const records = [
      rec('group', 'grp', 1, groupToPayload(GROUP)),
      ...[1, 2, 3, 4].map((i) => rec('player', `g${i}`, 1, { playerName: `Spieler ${i}` })),
      rec('sheet', 'shS', 1, sheetToPayload(sheetWith([], 'shS'), toGroup)),
      gameRec(mkGame(), 1, 'shS'),
    ];
    return { key: KEY, seq: records.length, records };
  }

  test('setzt den Zustand auf unshared statt ihn zu loeschen; Wiederbeitritt per Ruling 24', async () => {
    await repositories.rawSheetGroup().save({ ...GROUP, name: 'Alt' });
    const local = mkGame();
    await repositories.rawGameSheet().save(sheetWith([local], 'mine'));
    await repositories
      .syncState()
      .saveGroup(baseState({ adminToken: 'f'.repeat(32), pendingKey: 'c'.repeat(32) }));
    await repositories.syncState().saveOutboxEntry(addEntry(mkGame(), 1, 1));

    await useSyncStore.getState().unshareLocal('grp');

    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.status).toBe('unshared');
    expect(state.pendingKey).toBeNull();
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    expect(useSyncStore.getState().byGroup['grp']!.status).toBe('unshared');

    // Erfassung behandelt 'unshared' wie nicht geteilt.
    const mine = (await repositories.rawGameSheet().load('mine'))!;
    await repositories.gameSheet().save({ ...mine, title: 'Neu' });
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
    // Kein Abgleich mehr.
    await useSyncStore.getState().syncNow('grp');
    expect(api.push).not.toHaveBeenCalled();
    expect(api.pullAll).not.toHaveBeenCalled();

    const res = await applyJoin(snapshot(), {
      g1: { link: 'l1' },
      g2: { link: 'l2' },
      g3: { link: 'l3' },
      g4: { link: 'l4' },
    });

    expect(res.notices.map((n) => n.kind)).toContain('localCopyKept');
    const joined = (await repositories.syncState().loadGroup('grp'))!;
    expect(joined.status).toBe('shared');
    expect(joined.groupKey).toBe(KEY);
    expect(joined.adminToken).toBeNull();
    const copy = (await repositories.rawSheetGroup().loadAll()).find(
      (x) => x.name === 'Alt (lokale Kopie)',
    );
    expect(copy).toBeDefined();
  });
});

describe('typisierte Fehler fuer erledigte Eintraege', () => {
  test('resolve* auf fehlenden Eintrag wirft EntryGoneError', async () => {
    await expect(
      useSyncStore.getState().resolveVersionConflict('fehlt', 'resend'),
    ).rejects.toBeInstanceOf(EntryGoneError);
    await expect(useSyncStore.getState().resolveRejected('fehlt')).rejects.toBeInstanceOf(
      EntryGoneError,
    );
  });

  test('resolve* auf schon geklaerte Entscheidung wirft EntryGoneError', async () => {
    const e = addEntry(mkGame(), 1, 1);
    await repositories.syncState().saveOutboxEntry(e);
    await expect(
      useSyncStore.getState().resolveNumberTaken(e.id, 'append'),
    ).rejects.toBeInstanceOf(EntryGoneError);
    await expect(
      useSyncStore.getState().resolveVersionConflict(e.id, 'takeServer'),
    ).rejects.toBeInstanceOf(EntryGoneError);
  });

  test('answerQuestion ohne offene Frage wirft NoOpenQuestionError', async () => {
    await expect(
      useSyncStore.getState().answerQuestion('grp', { link: 'l1' }),
    ).rejects.toBeInstanceOf(NoOpenQuestionError);
  });
});

describe('(1) Rueckfrage beim Entfernen eines geteilten Bogens', () => {
  test('nur bei geteilter Quellgruppe und echtem Entfernen', async () => {
    expect(await removalReachesOthers('grp', { kind: 'delete' })).toBe(true);
    expect(await removalReachesOthers('grp', { kind: 'move', toGroupId: null })).toBe(true);
    expect(await removalReachesOthers('grp', { kind: 'move', toGroupId: 'andere' })).toBe(true);
    expect(await removalReachesOthers('grp', { kind: 'move', toGroupId: 'grp' })).toBe(false);
    expect(await removalReachesOthers(null, { kind: 'delete' })).toBe(false);
    expect(await removalReachesOthers('lokal', { kind: 'delete' })).toBe(false);
    await repositories.syncState().saveGroup(baseState({ status: 'unshared' }));
    expect(await removalReachesOthers('grp', { kind: 'delete' })).toBe(false);
  });
});
