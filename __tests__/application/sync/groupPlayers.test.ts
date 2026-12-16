import { repositories } from '@/application/stores/repositories';
import {
  addPlayerToSharedGroup,
  findDuplicateGroupNames,
  groupsOfPlayer,
  isGroupNameFree,
  linkPlayer,
  mergeInGroup,
  MergeConflictError,
  renameInGroup,
  unlinkPlayer,
} from '@/application/sync/groupPlayers';
import { setSyncApiForTest, useSyncStore } from '@/application/sync/syncStore';
import { NameTakenError } from '@/application/sync/syncingRepositories';
import { allGames, referencedPlayerIds } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { createGame, WinnerSide } from '@/domain/models/game';
import { baseState, fakeApi, mkGame, setupRepos, sheetWith } from './_syncFixtures';

const GROUP: SheetGroup = {
  id: 'grp',
  name: 'Stammtisch',
  type: GroupType.season,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  dirty: false,
};

let syncNow: jest.Mock;

beforeEach(async () => {
  await setupRepos();
  setSyncApiForTest(fakeApi());
  syncNow = jest.fn().mockResolvedValue(undefined);
  useSyncStore.setState({ syncNow });
  await repositories.rawSheetGroup().save(GROUP);
  await repositories.syncState().saveGroup(baseState());
});

const outbox = () => repositories.syncState().loadOutbox('grp');

describe('groupsOfPlayer', () => {
  test('listet lokale und geteilte Gruppen', async () => {
    await repositories.rawSheetGroup().save({ ...GROUP, id: 'loc', name: 'Lokal' });
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await repositories.rawGameSheet().save({ ...sheetWith([], 'sh2'), groupId: 'loc' });
    // Spieler l1 ist in beiden Gruppen; l9 nirgends
    const res = await groupsOfPlayer('l1');
    expect(res).toEqual(
      expect.arrayContaining([
        { groupId: 'grp', name: 'Stammtisch', shared: true, groupName: 'Spieler 1' },
        { groupId: 'loc', name: 'Lokal', shared: false, groupName: null },
      ]),
    );
    expect(res).toHaveLength(2);
    expect(await groupsOfPlayer('l9')).toEqual([]);
  });

  test('geteilte Gruppe ohne Bogen mit Verknuepfung wird gelistet', async () => {
    const res = await groupsOfPlayer('l2');
    expect(res).toEqual([
      { groupId: 'grp', name: 'Stammtisch', shared: true, groupName: 'Spieler 2' },
    ]);
  });
});

describe('Namen', () => {
  test('isGroupNameFree vergleicht getrimmt und ohne Gross-/Kleinschreibung', async () => {
    expect(await isGroupNameFree('grp', ' spieler 1 ')).toBe(false);
    expect(await isGroupNameFree('grp', 'spieler 1', 'g1')).toBe(true);
    expect(await isGroupNameFree('grp', 'Neu')).toBe(true);
    expect(await isGroupNameFree('unbekannt', 'Neu')).toBe(true);
  });

  test('renameInGroup mit belegtem Namen -> NameTakenError', async () => {
    await expect(renameInGroup('grp', 'g1', 'spieler 2')).rejects.toBeInstanceOf(NameTakenError);
    expect(await outbox()).toHaveLength(0);
  });

  test('renameInGroup aendert lokalen Namen nicht', async () => {
    await renameInGroup('grp', 'g1', 'Bernd');
    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks['g1']!.groupName).toBe('Bernd');
    const players = await repositories.player().loadAll();
    expect(players.find((p) => p.id === 'l1')!.playerName).toBe('Spieler 1');
    const out = await outbox();
    expect(out).toHaveLength(1);
    expect(out[0]!.change).toMatchObject({
      kind: 'player',
      entityId: 'g1',
      payload: { playerName: 'Bernd' },
      deleted: false,
    });
    expect(syncNow).toHaveBeenCalledWith('grp');
  });

  test('findDuplicateGroupNames findet Bernd/bernd', async () => {
    expect(await findDuplicateGroupNames('grp')).toEqual([]);
    const s = baseState();
    await repositories.syncState().saveGroup({
      ...s,
      playerLinks: {
        ...s.playerLinks,
        g1: { localPlayerId: 'l1', groupName: 'Bernd' },
        g2: { localPlayerId: 'l2', groupName: ' bernd' },
        g5: { localPlayerId: 'l1', groupName: 'bernd', aliasOf: 'g1' },
      },
    });
    const dups = await findDuplicateGroupNames('grp');
    expect(dups).toHaveLength(1);
    expect(dups[0]!.map((n) => n.trim().toLowerCase())).toEqual(['bernd', 'bernd']);
  });
});

describe('addPlayerToSharedGroup', () => {
  test('legt Gruppen-Spieler mit Gruppennamen an, lokaler Name bleibt', async () => {
    await repositories
      .player()
      .save({ id: 'l5', playerName: 'Lokal Fuenf', firstName: null, lastName: null });
    const id = await addPlayerToSharedGroup('grp', 'l5', 'Fuenf');
    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks[id]).toEqual({ localPlayerId: 'l5', groupName: 'Fuenf' });
    const out = await outbox();
    expect(out[0]!.change).toMatchObject({
      kind: 'player',
      entityId: id,
      payload: { playerName: 'Fuenf' },
    });
    const p = (await repositories.player().loadAll()).find((x) => x.id === 'l5');
    expect(p!.playerName).toBe('Lokal Fuenf');
  });

  test('belegter Name -> NameTakenError', async () => {
    await repositories
      .player()
      .save({ id: 'l5', playerName: 'Fuenf', firstName: null, lastName: null });
    await expect(addPlayerToSharedGroup('grp', 'l5', 'SPIELER 1')).rejects.toBeInstanceOf(
      NameTakenError,
    );
  });
});

describe('unlink und link', () => {
  test('unlinkPlayer legt neuen lokalen Spieler an und nichts verwaist', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    const newId = await unlinkPlayer('grp', 'g1');
    expect(newId).not.toBe('l1');
    const players = await repositories.player().loadAll();
    expect(players.find((p) => p.id === newId)!.playerName).toBe('Spieler 1');
    expect(players.some((p) => p.id === 'l1')).toBe(true);
    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks['g1']!.localPlayerId).toBe(newId);
    const sheet = await repositories.rawGameSheet().load('sh1');
    expect(sheet!.playerIds).toContain(newId);
    expect(sheet!.playerIds).not.toContain('l1');
    const g = [...allGames(sheet!)][0]!;
    expect(g.rePlayerIds).toContain(newId);
    expect(g.rePlayerIds).not.toContain('l1');
    // jede in Boegen/Spielen genutzte ID ist einem Gruppen-Spieler zugeordnet
    const linked = new Set(Object.values(state!.playerLinks).map((l) => l.localPlayerId));
    for (const id of referencedPlayerIds(sheet!)) expect(linked.has(id)).toBe(true);
    expect(await outbox()).toHaveLength(0);
  });

  test('linkPlayer stellt Verknuepfung und Boegen auf den anderen lokalen Spieler um', async () => {
    await repositories
      .player()
      .save({ id: 'l5', playerName: 'Fuenf', firstName: null, lastName: null });
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await linkPlayer('grp', 'g1', 'l5');
    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks['g1']!.localPlayerId).toBe('l5');
    const sheet = await repositories.rawGameSheet().load('sh1');
    expect(sheet!.playerIds).toContain('l5');
    expect(sheet!.playerIds).not.toContain('l1');
    expect(await outbox()).toHaveLength(0);
  });

  test('linkPlayer auf bereits verknuepften lokalen Spieler wird abgelehnt', async () => {
    await expect(linkPlayer('grp', 'g1', 'l2')).rejects.toThrow();
  });
});

describe('mergeInGroup', () => {
  test('erzeugt Spiel-Updates und einen Spieler-Tombstone', async () => {
    await repositories
      .player()
      .save({ id: 'l5', playerName: 'Fuenf', firstName: null, lastName: null });
    const game = createGame({
      rePlayerIds: ['l2', 'l3'],
      contraPlayerIds: ['l4', 'l5'],
      winner: WinnerSide.re,
      flagCodes: [],
      playedAt: new Date('2026-12-01T18:00:00.000Z'),
    });
    const sh = sheetWith([game]);
    await repositories.rawGameSheet().save({ ...sh, playerIds: ['l2', 'l3', 'l4', 'l5'] });
    const b = baseState({ versions: { 'player:g2': 4, 'sheet:sh1': 2 } });
    await repositories.syncState().saveGroup({
      ...b,
      playerLinks: { ...b.playerLinks, g5: { localPlayerId: 'l5', groupName: 'Fuenf' } },
    });
    const gameId = game.id;
    await mergeInGroup('grp', 'g1', 'g2');

    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks['g2']).toMatchObject({ localPlayerId: 'l1', aliasOf: 'g1' });
    const sheet = await repositories.rawGameSheet().load('sh1');
    expect(sheet!.playerIds).not.toContain('l2');
    const out = await outbox();
    const kinds = out.map((e) => [e.change.kind, e.change.entityId, e.change.deleted]);
    expect(kinds).toContainEqual(['sheet', 'sh1', false]);
    expect(kinds).toContainEqual(['game', gameId, false]);
    expect(kinds[kinds.length - 1]).toEqual(['player', 'g2', true]);
    const tomb = out[out.length - 1]!.change;
    expect(tomb.payload).toEqual({ mergedInto: 'g1' });
    expect(tomb.baseVersion).toBe(4);
    const payload = out.find((e) => e.change.kind === 'game')!.change.payload as {
      rePlayerIds: string[];
    };
    expect(payload.rePlayerIds).toEqual(['g1', 'g3']);
    expect(syncNow).toHaveBeenCalledWith('grp');
  });

  test('Bogen mit beiden Spielern -> MergeConflictError, nichts veraendert', async () => {
    // Bogen enthaelt l1 und l2 gemeinsam
    await repositories.rawGameSheet().save(sheetWith([]));
    await expect(mergeInGroup('grp', 'g1', 'g2')).rejects.toBeInstanceOf(MergeConflictError);
    expect(await outbox()).toHaveLength(0);
    const state = await repositories.syncState().loadGroup('grp');
    expect(state!.playerLinks['g2']!.aliasOf).toBeUndefined();
  });
});
