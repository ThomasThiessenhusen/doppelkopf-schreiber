import { applyImportPlan } from '@/application/import/importApply';
import type { ImportPlan } from '@/application/import/importDiff';
import { repositories, setSyncQueuedListener } from '@/application/stores/repositories';
import { useSheetGroupListStore } from '@/application/stores/sheetGroupListStore';
import { useSheetStore } from '@/application/stores/sheetStore';
import { PayloadTooLargeError } from '@/application/sync/payloads';
import {
  canAddGame,
  ensureGroupPlayer,
  NameTakenError,
  rebaseEdit,
  StaleSheetError,
  SyncLimitError,
} from '@/application/sync/syncingRepositories';
import { emitSheetsChanged } from '@/application/sync/sheetEvents';
import { setSyncApiForTest, useSyncStore, withGroupLock } from '@/application/sync/syncStore';
import { allGames } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import {
  baseState,
  fakeApi,
  gameRec,
  mkGame,
  resetSeq,
  setupRepos,
  sheetWith,
} from './_syncFixtures';

let queued: jest.Mock<void, [string]>;

const GROUP: SheetGroup = {
  id: 'grp',
  name: 'Stammtisch',
  type: GroupType.season,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  dirty: false,
};

beforeEach(async () => {
  await setupRepos();
  setSyncApiForTest(fakeApi());
  queued = jest.fn();
  setSyncQueuedListener(queued);
  await repositories.rawSheetGroup().save(GROUP);
  await repositories.syncState().saveGroup(baseState());
});

async function outbox() {
  return repositories.syncState().loadOutbox('grp');
}

describe('Erfassung an der Repository-Grenze', () => {
  test('Spiel in geteiltem Bogen hinzufuegen legt einen Eintrag an', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await useSheetStore.getState().load('sh1');
    const g = mkGame();
    await useSheetStore.getState().addGame(g);

    const out = await outbox();
    expect(out).toHaveLength(1);
    expect(out[0]!.change).toMatchObject({
      kind: 'game',
      entityId: g.id,
      sheetId: 'sh1',
      baseVersion: 0,
      expectedGameNumber: 2,
      deleted: false,
    });
    expect((out[0]!.change.payload as { rePlayerIds: string[] }).rePlayerIds).toEqual(['g1', 'g2']);
    expect(queued).toHaveBeenCalledWith('grp');
    const stored = await repositories.gameSheet().load('sh1');
    expect([...allGames(stored!)].map((x) => x.id)).toContain(g.id);
  });

  test('Spiel in ungeteiltem Bogen legt nichts an', async () => {
    await repositories.rawGameSheet().save({ ...sheetWith([]), groupId: null });
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().addGame(mkGame());

    expect(await outbox()).toHaveLength(0);
    expect(queued).not.toHaveBeenCalled();
    const stored = await repositories.gameSheet().load('sh1');
    expect([...allGames(stored!)]).toHaveLength(1);
  });

  test('Bogen in geteilte Gruppe verschieben laedt Bogen und alle Spiele hoch', async () => {
    const games = [mkGame(), mkGame(), mkGame()];
    await repositories.rawGameSheet().save({ ...sheetWith(games), groupId: null });
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().setGroup('grp');

    const out = await outbox();
    expect(out.map((e) => [e.change.kind, e.change.entityId, e.change.expectedGameNumber])).toEqual(
      [
        ['sheet', 'sh1', null],
        ['game', games[0]!.id, 1],
        ['game', games[1]!.id, 2],
        ['game', games[2]!.id, 3],
      ],
    );
    expect((out[0]!.change.payload as { playerIds: string[] }).playerIds).toEqual([
      'g1',
      'g2',
      'g3',
      'g4',
    ]);
    expect(queued).toHaveBeenCalledWith('grp');
  });

  test('Bogen aus geteilter Gruppe nehmen erzeugt sheetDelete, lokale Kopie bleibt', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await repositories.syncState().saveGroup(baseState({ versions: { 'sheet:sh1': 3 } }));
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().setGroup(null);

    const out = await outbox();
    expect(out).toHaveLength(1);
    expect(out[0]!.change).toMatchObject({
      kind: 'sheet',
      entityId: 'sh1',
      deleted: true,
      payload: null,
      baseVersion: 3,
    });
    const stored = await repositories.gameSheet().load('sh1');
    expect(stored?.groupId).toBeNull();
    expect([...allGames(stored!)]).toHaveLength(1);
  });

  test('geteilten Bogen loeschen erzeugt sheetDelete', async () => {
    await repositories.rawGameSheet().save(sheetWith([]));
    await repositories.gameSheet().delete('sh1');

    const out = await outbox();
    expect(out.map((e) => [e.change.kind, e.change.deleted])).toEqual([['sheet', true]]);
    expect(await repositories.gameSheet().load('sh1')).toBeNull();
  });

  test('Gruppe umbenennen erzeugt group-Eintrag, unveraendert speichern nicht', async () => {
    await repositories.sheetGroup().save({ ...GROUP, updatedAt: new Date() });
    expect(await outbox()).toHaveLength(0);

    await useSheetGroupListStore.getState().refresh();
    await useSheetGroupListStore.getState().rename('grp', 'Donnerstagsrunde');
    const out = await outbox();
    expect(out).toHaveLength(1);
    expect(out[0]!.change).toMatchObject({
      kind: 'group',
      entityId: 'grp',
      payload: { name: 'Donnerstagsrunde', type: 'season' },
    });
  });

  test('Serie zuordnen, umbenennen und aufloesen erzeugt je einen group-Eintrag', async () => {
    await useSheetGroupListStore.getState().refresh();
    const store = useSheetGroupListStore.getState();
    await store.setSeries('grp', { id: 's1', name: 'Donnerstag' });
    await useSheetGroupListStore.getState().renameSeries('s1', 'Donnerstagsrunde');
    await useSheetGroupListStore.getState().dissolveSeries('s1');
    const out = await outbox();
    expect(out.map((e) => (e.change.payload as { series: unknown }).series)).toEqual([
      { id: 's1', name: 'Donnerstag' },
      { id: 's1', name: 'Donnerstagsrunde' },
      null,
    ]);
    expect(useSheetGroupListStore.getState().groups.find((g) => g.id === 'grp')?.series).toBeUndefined();
  });

  test('lokales Loeschen der Gruppe sendet nichts (Cascade)', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().addGame(mkGame());
    expect(await outbox()).toHaveLength(1);
    queued.mockClear();

    await useSheetGroupListStore.getState().deleteWithSheetsCascaded('grp');

    expect(await outbox()).toHaveLength(0);
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
    expect(await repositories.gameSheet().load('sh1')).toBeNull();
    expect(queued).not.toHaveBeenCalled();
  });

  test('lokales Loeschen der Gruppe sendet nichts (Decoupled), Bogen bleibt', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));

    await useSheetGroupListStore.getState().deleteWithSheetsDecoupled('grp');

    expect(await outbox()).toHaveLength(0);
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
    expect((await repositories.gameSheet().load('sh1'))?.groupId).toBeNull();
    expect(queued).not.toHaveBeenCalled();
  });

  test('101. Spiel im geteilten Bogen -> SyncLimitError', async () => {
    const games = Array.from({ length: 100 }, () => mkGame());
    const sheet = sheetWith(games);
    await repositories.rawGameSheet().save(sheet);
    expect(canAddGame(sheet, true)).toBe(false);
    expect(canAddGame(sheet, false)).toBe(true);
    expect(canAddGame(sheetWith(games.slice(1)), true)).toBe(true);

    await useSheetStore.getState().load('sh1');
    await expect(useSheetStore.getState().addGame(mkGame())).rejects.toBeInstanceOf(SyncLimitError);
    expect(await outbox()).toHaveLength(0);
    const stored = await repositories.gameSheet().load('sh1');
    expect([...allGames(stored!)]).toHaveLength(100);
  });

  test('unverknuepfter lokaler Spieler bekommt Gruppen-Spieler und player-Eintrag', async () => {
    const links = { ...baseState().playerLinks };
    delete links['g4'];
    await repositories.syncState().saveGroup(baseState({ playerLinks: links }));
    await repositories.rawGameSheet().save(sheetWith([]));
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().addGame(mkGame());

    const state = await repositories.syncState().loadGroup('grp');
    const newLink = Object.entries(state!.playerLinks).find(([, l]) => l.localPlayerId === 'l4');
    expect(newLink).toBeDefined();
    expect(newLink![1].groupName).toBe('Spieler 4');
    const out = await outbox();
    expect(out.map((e) => e.change.kind)).toEqual(['player', 'game']);
    expect(out[0]!.change).toMatchObject({
      entityId: newLink![0],
      payload: { playerName: 'Spieler 4' },
      baseVersion: 0,
    });
    expect(out[0]!.seqNo).toBeLessThan(out[1]!.seqNo);
    expect((out[1]!.change.payload as { contraPlayerIds: string[] }).contraPlayerIds).toEqual([
      'g3',
      newLink![0],
    ]);
  });

  test('ensureGroupPlayer: belegter Gruppenname -> NameTakenError, nichts gespeichert', async () => {
    const links = { ...baseState().playerLinks };
    links['g4'] = { localPlayerId: 'other', groupName: ' spieler 4 ' };
    await repositories.syncState().saveGroup(baseState({ playerLinks: links }));
    const p4 = (await repositories.player().loadAll()).find((p) => p.id === 'l4')!;

    await expect(ensureGroupPlayer('grp', p4, repositories.captureDeps())).rejects.toBeInstanceOf(
      NameTakenError,
    );
    expect(await outbox()).toHaveLength(0);

    // Bereits verknuepft: liefert die bestehende Gruppen-ID, kein neuer Eintrag.
    const p1 = (await repositories.player().loadAll()).find((p) => p.id === 'l1')!;
    expect(await ensureGroupPlayer('grp', p1, repositories.captureDeps())).toBe('g1');
    expect(await outbox()).toHaveLength(0);
  });

  test('zu grosser Payload: lokales Speichern scheitert, nichts im Ausgang', async () => {
    await repositories.rawGameSheet().save(sheetWith([]));
    const big = { ...sheetWith([]), title: 'x'.repeat(20000) };
    await expect(repositories.gameSheet().save(big)).rejects.toBeInstanceOf(PayloadTooLargeError);
    expect(await outbox()).toHaveLength(0);
    expect((await repositories.gameSheet().load('sh1'))?.title).not.toBe(big.title);
  });
});

describe('Drei-Wege-Speichern, Alias, Grenzen, Backup (Ruling 16)', () => {
  test('veralteter Store-Bogen loescht keine fremden Spiele', async () => {
    const mine = mkGame();
    await repositories.rawGameSheet().save(sheetWith([mine]));
    await useSheetStore.getState().load('sh1');
    // Ein Durchgang hat inzwischen ein fremdes Spiel gespeichert (inneres Repository).
    const remote = mkGame();
    await repositories.rawGameSheet().save(sheetWith([mine, remote]));
    const added = mkGame();
    await useSheetStore.getState().addGame(added);

    const out = await outbox();
    expect(out.some((e) => e.change.deleted)).toBe(false);
    expect(out.map((e) => e.change.entityId)).toEqual([added.id]);
    const stored = await repositories.gameSheet().load('sh1');
    expect([...allGames(stored!)].map((g) => g.id)).toEqual([mine.id, remote.id, added.id]);
    const shown = useSheetStore.getState().state;
    expect(shown.status === 'data' && [...allGames(shown.value)].length).toBe(3);
  });

  test('saveEdit wendet nur die eigene Aenderung an', async () => {
    const g1 = mkGame();
    const remote = mkGame();
    const base = sheetWith([g1]);
    await repositories.rawGameSheet().save(sheetWith([g1, remote]));
    const edited = {
      ...base,
      title: 'Neu',
      rounds: [{ index: 0, games: [{ ...g1, note: 'geaendert' }] }],
    };
    const result = await repositories.gameSheet().saveEdit(base, edited);

    expect(result.title).toBe('Neu');
    expect([...allGames(result)].map((g) => [g.id, g.note])).toEqual([
      [g1.id, 'geaendert'],
      [remote.id, null],
    ]);
    expect(await repositories.gameSheet().load('sh1')).toEqual(result);
    const out = await outbox();
    expect(out.map((e) => [e.change.kind, e.change.entityId, e.change.deleted])).toEqual([
      ['sheet', 'sh1', false],
      ['game', g1.id, false],
    ]);
  });

  test('save eines geteilten Bogens mit fehlenden Spielen -> StaleSheetError', async () => {
    const g1 = mkGame();
    await repositories.rawGameSheet().save(sheetWith([g1, mkGame()]));
    await expect(repositories.gameSheet().save(sheetWith([g1]))).rejects.toBeInstanceOf(
      StaleSheetError,
    );
    expect(await outbox()).toHaveLength(0);
    expect([...allGames((await repositories.gameSheet().load('sh1'))!)]).toHaveLength(2);
  });

  test('offener Bogen wird nach Sync-Durchgang neu geladen', async () => {
    const mine = mkGame();
    await repositories.rawGameSheet().save(sheetWith([mine]));
    await repositories.syncState().saveGroup(baseState({ gameOrder: { sh1: [mine.id] } }));
    await useSheetStore.getState().load('sh1');
    const remote = mkGame();
    const api = fakeApi();
    resetSeq();
    api.pullAll.mockResolvedValueOnce({ seq: 1, changes: [gameRec(remote)] });
    setSyncApiForTest(api);

    await useSyncStore.getState().syncNow('grp');
    // Das Neuladen laeuft asynchron nach dem Durchgang.
    await new Promise((r) => setImmediate(r));

    const shown = useSheetStore.getState().state;
    expect(shown.status).toBe('data');
    expect(shown.status === 'data' && [...allGames(shown.value)].map((g) => g.id)).toEqual([
      mine.id,
      remote.id,
    ]);
  });

  test('Alias-Verknuepfung wird nicht gesendet', async () => {
    const links = {
      ...baseState().playerLinks,
      g9: { localPlayerId: 'l1', groupName: 'Spieler 1', aliasOf: 'g1' },
    };
    await repositories.syncState().saveGroup(baseState({ playerLinks: links }));
    await repositories.rawGameSheet().save(sheetWith([]));
    await useSheetStore.getState().load('sh1');
    await useSheetStore.getState().addGame(mkGame());

    const out = await outbox();
    expect(out.map((e) => e.change.kind)).toEqual(['game']);
    expect((out[0]!.change.payload as { rePlayerIds: string[] }).rePlayerIds).toEqual(['g1', 'g2']);
  });

  test('fehlgeschlagene Erfassung setzt den Store zurueck', async () => {
    await repositories.rawGameSheet().save(sheetWith([]));
    await useSheetStore.getState().load('sh1');
    await expect(useSheetStore.getState().renameSheet('x'.repeat(20000))).rejects.toBeInstanceOf(
      PayloadTooLargeError,
    );
    const shown = useSheetStore.getState().state;
    expect(shown.status === 'data' && shown.value.title).toBeNull();
    expect(await outbox()).toHaveLength(0);
  });

  test('Bogen mit 101 Spielen in geteilte Gruppe -> SyncLimitError', async () => {
    const games = Array.from({ length: 101 }, () => mkGame());
    await repositories.rawGameSheet().save({ ...sheetWith(games), groupId: null });
    await useSheetStore.getState().load('sh1');
    await expect(useSheetStore.getState().setGroup('grp')).rejects.toBeInstanceOf(SyncLimitError);
    expect(await outbox()).toHaveLength(0);
    expect((await repositories.gameSheet().load('sh1'))?.groupId).toBeNull();

    // 51. Bogen in der geteilten Gruppe
    for (let i = 0; i < 50; i++) await repositories.rawGameSheet().save(sheetWith([], `s${i}`));
    await expect(
      repositories.gameSheet().save({ ...sheetWith([], 'neu'), groupId: 'grp' }),
    ).rejects.toBeInstanceOf(SyncLimitError);
    expect(await repositories.gameSheet().load('neu')).toBeNull();
  });

  test('Backup-Ersetzen ueberspringt geteilte Boegen', async () => {
    const g1 = mkGame();
    const local = sheetWith([g1]);
    await repositories.rawGameSheet().save(local);
    const plan: ImportPlan = {
      players: [],
      groups: [],
      sheets: [
        {
          imported: { ...sheetWith([]), title: 'Backup' },
          localExisting: local,
          possibleDuplicateOf: null,
          suggested: { kind: 'replaceLocal' },
        },
      ],
      settings: null,
    };
    const result = await applyImportPlan(plan);

    expect(result.sharedSheetsSkipped).toBe(1);
    expect(result.sheetsReplaced).toBe(0);
    const stored = await repositories.gameSheet().load('sh1');
    expect(stored?.title).toBeNull();
    expect([...allGames(stored!)]).toHaveLength(1);
    expect(await outbox()).toHaveLength(0);
  });
});

describe('Anzeige waehrend Speichern, Kopf je Feld (Ruling 17)', () => {
  test('Reload waehrend laufendem saveEdit verdeckt die eigene Aenderung nicht', async () => {
    const mine = mkGame();
    await repositories.rawGameSheet().save(sheetWith([mine]));
    await useSheetStore.getState().load('sh1');
    // Ein Durchgang haelt den Gruppen-Lock; das Speichern wartet darauf.
    let release: () => void = () => {};
    const held = withGroupLock('grp', () => new Promise<void>((r) => (release = r)));
    const added = mkGame();
    const saving = useSheetStore.getState().addGame(added);
    await new Promise((r) => setImmediate(r));
    const remote = mkGame();
    await repositories.rawGameSheet().save(sheetWith([mine, remote]));
    emitSheetsChanged(['sh1']);
    await new Promise((r) => setImmediate(r));

    const during = useSheetStore.getState().state;
    expect(during.status === 'data' && [...allGames(during.value)].map((g) => g.id)).toContain(
      added.id,
    );

    release();
    await held;
    await saving;
    await new Promise((r) => setImmediate(r));
    const after = useSheetStore.getState().state;
    expect(after.status === 'data' && [...allGames(after.value)].map((g) => g.id)).toEqual([
      mine.id,
      remote.id,
      added.id,
    ]);
  });

  test('Kopf-Rebase uebernimmt nur geaenderte Felder', () => {
    const base = sheetWith([]);
    const remotePlayed = new Date('2026-12-05T18:00:00.000Z');
    const stored = { ...sheetWith([mkGame()]), playedAt: remotePlayed };
    const edited = { ...base, title: 'Neu' };
    const result = rebaseEdit(stored, base, edited);
    expect(result.title).toBe('Neu');
    expect(result.playedAt).toEqual(remotePlayed);
    expect([...allGames(result)]).toHaveLength(1);
  });

  test('saveEdit auf fremd geloeschten geteilten Bogen -> StaleSheetError', async () => {
    const base = sheetWith([]);
    await expect(
      repositories.gameSheet().saveEdit(base, { ...base, title: 'x' }),
    ).rejects.toBeInstanceOf(StaleSheetError);
    expect(await outbox()).toHaveLength(0);
    expect(await repositories.gameSheet().load('sh1')).toBeNull();
  });
});
