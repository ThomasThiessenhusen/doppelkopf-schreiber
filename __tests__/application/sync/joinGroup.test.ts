import { repositories } from '@/application/stores/repositories';
import {
  applyJoin,
  buildJoinPlan,
  fetchSnapshot,
  JoinDecisionError,
  NoDisplayNameError,
  parseInviteKey,
  validateJoinDecisions,
  type JoinDecisions,
  type JoinSnapshot,
} from '@/application/sync/joinGroup';
import { groupToPayload, sheetToPayload } from '@/application/sync/payloads';
import { setSyncApiForTest, useSyncStore } from '@/application/sync/syncStore';
import { SyncHttpError } from '@/data/sync/syncApi';
import { allGames } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import {
  fakeApi,
  gameRec,
  mkGame,
  PLAYERS,
  rec,
  resetSeq,
  setupRepos,
  sheetWith,
  toGroup,
  type FakeApi,
} from './_syncFixtures';

const KEY = '0123456789abcdef0123456789abcdef';

const GROUP: SheetGroup = {
  id: 'grp',
  name: 'Stammtisch',
  type: GroupType.season,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  dirty: false,
};

const LINK_ALL: JoinDecisions = {
  g1: { link: 'l1' },
  g2: { link: 'l2' },
  g3: { link: 'l3' },
  g4: { link: 'l4' },
};

let api: FakeApi;

beforeEach(async () => {
  resetSeq();
  await setupRepos();
  await repositories.settings().save({
    ...(await repositories.settings().load()),
    displayName: 'Anna',
  });
  api = fakeApi();
  setSyncApiForTest(api);
});

/** Server-Stand: Gruppe, vier Spieler, ein Bogen `shS` mit `gameCount` Spielen (Reihenfolge = seq). */
function snapshot(gameCount = 5, playerNames?: string[]): { snap: JoinSnapshot; ids: string[] } {
  const games = Array.from({ length: gameCount }, () => mkGame());
  const records = [
    rec('group', 'grp', 1, groupToPayload(GROUP)),
    ...[1, 2, 3, 4].map((i) =>
      rec('player', `g${i}`, 1, { playerName: playerNames?.[i - 1] ?? `Spieler ${i}` }),
    ),
    rec('sheet', 'shS', 1, sheetToPayload(sheetWith([], 'shS'), toGroup)),
    ...games.map((g) => gameRec(g, 1, 'shS')),
  ];
  return { snap: { key: KEY, seq: records.length, records }, ids: games.map((g) => g.id) };
}

describe('parseInviteKey', () => {
  test('erkennt Link, /g/, #join= und nackten Schluessel, lehnt 31 Zeichen ab', () => {
    expect(parseInviteKey(`https://mein-naechster-urlaub.de/g/${KEY}`)).toBe(KEY);
    expect(parseInviteKey(`Komm in die Gruppe: http://x.example/g/${KEY}?a=1 bis gleich`)).toBe(
      KEY,
    );
    expect(parseInviteKey(`https://example.org/app/#join=${KEY}`)).toBe(KEY);
    expect(parseInviteKey(`  \n${KEY}\t `)).toBe(KEY);
    expect(parseInviteKey(KEY.toUpperCase())).toBe(KEY);
    expect(parseInviteKey(`/g/${KEY.toUpperCase()}`)).toBe(KEY);

    expect(parseInviteKey(KEY.slice(1))).toBeNull();
    expect(parseInviteKey(`https://mein-naechster-urlaub.de/g/${KEY.slice(1)}`)).toBeNull();
    expect(parseInviteKey(`${KEY}0`)).toBeNull();
    expect(parseInviteKey(`/g/${KEY}0`)).toBeNull();
    expect(parseInviteKey(`${'z'.repeat(32)}`)).toBeNull();
    expect(parseInviteKey('')).toBeNull();
  });
});

describe('fetchSnapshot', () => {
  test('liest alles ab seq 0; 404/410 werden weitergereicht', async () => {
    const { snap } = snapshot(1);
    api.pullAll.mockResolvedValueOnce({ seq: snap.seq, changes: snap.records });
    expect(await fetchSnapshot(KEY, api)).toEqual(snap);
    expect(api.pullAll).toHaveBeenCalledWith(KEY, 0);

    api.pullAll.mockRejectedValueOnce(new SyncHttpError(404, 'not_found', null, null));
    await expect(fetchSnapshot(KEY, api)).rejects.toMatchObject({ status: 404 });
    api.pullAll.mockRejectedValueOnce(new SyncHttpError(410, 'gone', null, null));
    await expect(fetchSnapshot(KEY, api)).rejects.toMatchObject({ status: 410 });
  });
});

describe('buildJoinPlan', () => {
  test('gleichnamiger lokaler Spieler wird nur vorgeschlagen', async () => {
    const { snap } = snapshot(5, ['spieler 1 ', 'Spieler 2', 'Spieler 3', 'Neuling']);
    const plan = buildJoinPlan(snap, PLAYERS);

    expect(plan.groupName).toBe('Stammtisch');
    expect(plan.sheets).toBe(1);
    expect(plan.games).toBe(5);
    expect(plan.players).toEqual([
      { groupPlayerId: 'g1', groupName: 'spieler 1', suggestion: { link: 'l1' } },
      { groupPlayerId: 'g2', groupName: 'Spieler 2', suggestion: { link: 'l2' } },
      { groupPlayerId: 'g3', groupName: 'Spieler 3', suggestion: { link: 'l3' } },
      { groupPlayerId: 'g4', groupName: 'Neuling', suggestion: { createNew: 'Neuling' } },
    ]);

    // Vorschlag allein veraendert nichts, und ohne Entscheidungen wird nicht beigetreten.
    await expect(applyJoin(snap, {})).rejects.toBeInstanceOf(JoinDecisionError);
    expect(await repositories.rawSheetGroup().load('grp')).toBeNull();
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
    expect(await repositories.player().loadAll()).toHaveLength(4);
  });
});

describe('validateJoinDecisions', () => {
  test('neu anlegen mit belegtem lokalem Namen verlangt neuen Namen', async () => {
    const { snap } = snapshot();
    const decisions: JoinDecisions = {
      ...LINK_ALL,
      g4: { createNew: ' SPIELER 2 ' },
    };
    expect(validateJoinDecisions(decisions, PLAYERS)).toEqual(['g4']);
    await expect(applyJoin(snap, decisions)).rejects.toBeInstanceOf(JoinDecisionError);
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();

    expect(validateJoinDecisions({ ...LINK_ALL, g4: { createNew: 'Dora' } }, PLAYERS)).toEqual([]);
  });

  test('doppelter Link, doppelter neuer Name und leerer Name sind gesperrt', () => {
    expect(
      validateJoinDecisions(
        { g1: { link: 'l1' }, g2: { link: 'l1' }, g3: { link: 'l3' } },
        PLAYERS,
      ),
    ).toEqual(['g1', 'g2']);
    expect(
      validateJoinDecisions(
        { g1: { createNew: 'Dora' }, g2: { createNew: 'dora' }, g3: { createNew: '  ' } },
        PLAYERS,
      ),
    ).toEqual(['g1', 'g2', 'g3']);
  });
});

describe('applyJoin', () => {
  test('baut Runden aus Server-Reihenfolge und speichert den Sync-Zustand', async () => {
    const { snap, ids } = snapshot(5);
    // Reihenfolge der Eintraege im Paket ist egal, es zaehlt seq.
    const shuffled = { ...snap, records: [...snap.records].reverse() };

    const groupId = await applyJoin(shuffled, LINK_ALL);
    expect(groupId).toBe('grp');

    const sheet = await repositories.rawGameSheet().load('shS');
    expect(sheet?.groupId).toBe('grp');
    expect(sheet?.rounds.map((r) => r.games.length)).toEqual([4, 1]);
    expect([...allGames(sheet!)].map((g) => g.id)).toEqual(ids);
    expect(sheet?.playerIds).toEqual(['l1', 'l2', 'l3', 'l4']);

    expect((await repositories.rawSheetGroup().load('grp'))?.name).toBe('Stammtisch');

    const state = await repositories.syncState().loadGroup('grp');
    expect(state).toMatchObject({
      groupId: 'grp',
      groupKey: KEY,
      adminToken: null,
      status: 'shared',
      serverCreated: true,
      uploadComplete: true,
      lastSeq: snap.seq,
      pendingKey: null,
      pausedRecords: [],
    });
    expect(state?.gameOrder['shS']).toEqual(ids);
    expect(state?.versions['sheet:shS']).toBe(1);
    expect(state?.playerLinks['g1']).toEqual({ localPlayerId: 'l1', groupName: 'Spieler 1' });
    // Nichts Lokales wurde als eigene Aenderung erfasst.
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
  });

  test('createNew legt einen neuen lokalen Spieler an, Link bleibt unberuehrt', async () => {
    const { snap } = snapshot(1);
    await applyJoin(snap, { ...LINK_ALL, g4: { createNew: 'Dora' } });

    const players = await repositories.player().loadAll();
    expect(players).toHaveLength(5);
    const dora = players.find((p) => p.playerName === 'Dora')!;
    const state = await repositories.syncState().loadGroup('grp');
    expect(state?.playerLinks['g4']).toEqual({ localPlayerId: dora.id, groupName: 'Spieler 4' });
    const sheet = await repositories.rawGameSheet().load('shS');
    expect(sheet?.playerIds[3]).toBe(dora.id);
  });

  test('laesst andere lokale Gruppen und Boegen unveraendert', async () => {
    const other: SheetGroup = { ...GROUP, id: 'other', name: 'Andere' };
    await repositories.rawSheetGroup().save(other);
    const otherSheet = { ...sheetWith([mkGame()], 'oth'), groupId: 'other' };
    const looseSheet = { ...sheetWith([mkGame()], 'loose'), groupId: null };
    await repositories.rawGameSheet().save(otherSheet);
    await repositories.rawGameSheet().save(looseSheet);
    const before = await repositories.rawGameSheet().loadAll();

    await applyJoin(snapshot(2).snap, LINK_ALL);

    const after = await repositories.rawGameSheet().loadAll();
    expect(after.filter((s) => s.id !== 'shS')).toEqual(before);
    expect(await repositories.rawSheetGroup().load('other')).toEqual(other);
    expect(await repositories.player().loadAll()).toHaveLength(4);
    expect(await repositories.syncState().loadGroup('other')).toBeNull();
  });

  test('erneuter Beitritt: Server-Stand ersetzt, nur lokale Boegen werden abgekoppelt', async () => {
    await repositories.rawSheetGroup().save({ ...GROUP, name: 'Alt' });
    // Bogen shS lokal mit anderem Stand, Bogen mine nur lokal (nicht auf dem Server).
    await repositories.rawGameSheet().save(sheetWith([mkGame(), mkGame()], 'shS'));
    await repositories.rawGameSheet().save(sheetWith([mkGame()], 'mine'));
    await repositories.syncState().saveOutboxEntry({
      id: 'old',
      groupId: 'grp',
      seqNo: 1,
      change: {
        clientChangeId: 'old',
        kind: 'game',
        entityId: 'x',
        sheetId: 'mine',
        baseVersion: 0,
        expectedGameNumber: 1,
        forceAppend: false,
        deleted: false,
        payload: {},
        deviceName: 'Anna',
      },
      decision: null,
      chainedTo: null,
    });

    const { snap, ids } = snapshot(3);
    await applyJoin(snap, LINK_ALL);

    const shS = await repositories.rawGameSheet().load('shS');
    expect([...allGames(shS!)].map((g) => g.id)).toEqual(ids);
    const mine = await repositories.rawGameSheet().load('mine');
    expect(mine).not.toBeNull();
    expect(mine?.groupId).toBeNull();
    expect([...allGames(mine!)]).toHaveLength(1);
    expect((await repositories.rawSheetGroup().load('grp'))?.name).toBe('Stammtisch');
    expect(await repositories.syncState().loadOutbox('grp')).toEqual([]);
  });

  test('ohne Anzeigenamen wird nicht beigetreten', async () => {
    await repositories.settings().save({
      ...(await repositories.settings().load()),
      displayName: null,
    });
    await expect(applyJoin(snapshot(1).snap, LINK_ALL)).rejects.toBeInstanceOf(NoDisplayNameError);
    expect(await repositories.rawSheetGroup().load('grp')).toBeNull();
  });

  test('stoesst danach einen normalen Abgleich an', async () => {
    const { snap } = snapshot(1);
    await applyJoin(snap, LINK_ALL);
    await useSyncStore.getState().syncNow('grp');
    expect(api.pullAll).toHaveBeenCalledWith(KEY, snap.seq);
  });
});
