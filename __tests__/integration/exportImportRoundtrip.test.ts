import { exportBackup, exportGroup, exportSheet } from '@/application/export/exportService';
import { applyImportPlan, countSyncOutboxDiscarded } from '@/application/import/importApply';
import { buildImportPlan, type ImportPlan, type LocalState } from '@/application/import/importDiff';
import { parseExportFile } from '@/application/import/importParser';
import {
  _overrideRepositoriesForTest,
  repositories,
} from '@/application/stores/repositories';
import { createLocalGameSheetRepository } from '@/data/repositories/gameSheetRepository';
import { createLocalPlayerRepository } from '@/data/repositories/playerRepository';
import { createLocalSettingsRepository } from '@/data/repositories/settingsRepository';
import { createLocalSheetGroupRepository } from '@/data/repositories/sheetGroupRepository';
import { withGroupLock } from '@/application/sync/groupLock';
import { setSyncApiForTest } from '@/application/sync/syncStore';
import type { SharedGroupState } from '@/data/sync/syncState';
import { createLocalSyncStateRepository } from '@/data/sync/syncStateRepository';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { createInMemoryStorage } from '../data/_inMemoryStorage';
import { fakeApi, mkGame, sheetWith } from '../application/sync/_syncFixtures';

const epoch = new Date('2026-05-01T00:00:00.000Z');

function p(id: string, name: string): Player {
  return { id, playerName: name, firstName: null, lastName: null };
}
function s(
  id: string,
  playerIds: readonly string[],
  groupId: string | null = null,
): GameSheet {
  return {
    id,
    title: null,
    createdAt: epoch,
    playedAt: epoch,
    updatedAt: epoch,
    playerIds,
    rounds: [],
    dirty: false,
    stackingModeOverride: null,
    specialPointsOverride: null,
    groupId,
    substitutions: [],
  };
}
function g(id: string, name: string): SheetGroup {
  return {
    id,
    name,
    type: GroupType.season,
    createdAt: epoch,
    updatedAt: epoch,
    dirty: false,
  };
}

test('full backup round-trip into empty storage reproduces source byte-for-byte', async () => {
  // === Source storage ===
  const sourceStorage = createInMemoryStorage();
  _overrideRepositoriesForTest({
    storage: sourceStorage,
    player: createLocalPlayerRepository(sourceStorage),
    gameSheet: createLocalGameSheetRepository(sourceStorage),
    sheetGroup: createLocalSheetGroupRepository(sourceStorage),
    settings: createLocalSettingsRepository(sourceStorage),
  });
  await repositories.player().save(p('a', 'Anna'));
  await repositories.player().save(p('b', 'Ben'));
  await repositories.player().save(p('c', 'Carla'));
  await repositories.player().save(p('d', 'Dirk'));
  await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
  await repositories.gameSheet().save(s('sh-1', ['a', 'b', 'c', 'd'], 'grp-1'));
  await repositories.settings().save({
    defaultStackingMode: BockStackingMode.doppelbock,
    language: 'de',
    disabledSpecialPoints: [],
    displayName: null,
  });

  const file = await exportBackup();
  const serialised = JSON.stringify(file.envelope);

  // === Target storage (empty) ===
  const targetStorage = createInMemoryStorage();
  _overrideRepositoriesForTest({
    storage: targetStorage,
    player: createLocalPlayerRepository(targetStorage),
    gameSheet: createLocalGameSheetRepository(targetStorage),
    sheetGroup: createLocalSheetGroupRepository(targetStorage),
    settings: createLocalSettingsRepository(targetStorage),
  });

  const parsed = parseExportFile(serialised);
  const local: LocalState = {
    players: await repositories.player().loadAll(),
    groups: await repositories.sheetGroup().loadAll(),
    sheets: await repositories.gameSheet().loadAll(),
    settings: await repositories.settings().load(),
  };
  const plan = buildImportPlan(parsed, local);
  await applyImportPlan(plan, {
    settings: parsed.envelope.payload.settings ?? undefined,
  });

  // === Compare ===
  expect((await repositories.player().loadAll()).map((p) => p.id).sort()).toEqual([
    'a',
    'b',
    'c',
    'd',
  ]);
  const sheets = await repositories.gameSheet().loadAll();
  expect(sheets.map((s) => s.id)).toEqual(['sh-1']);
  expect(sheets[0]!.playerIds).toEqual(['a', 'b', 'c', 'd']);
  expect(sheets[0]!.groupId).toBe('grp-1');
  expect(await repositories.settings().load()).toEqual({
    defaultStackingMode: BockStackingMode.doppelbock,
    disabledSpecialPoints: [],
    displayName: null,
    language: 'de',
  });
});

test('round-trip into storage with overlapping player id leaves the local pool entry unchanged', async () => {
  const sourceStorage = createInMemoryStorage();
  _overrideRepositoriesForTest({
    storage: sourceStorage,
    player: createLocalPlayerRepository(sourceStorage),
    gameSheet: createLocalGameSheetRepository(sourceStorage),
    sheetGroup: createLocalSheetGroupRepository(sourceStorage),
    settings: createLocalSettingsRepository(sourceStorage),
  });
  await repositories.player().save(p('a', 'Anna-Source'));
  await repositories.player().save(p('b', 'Ben'));
  await repositories.player().save(p('c', 'Carla'));
  await repositories.player().save(p('d', 'Dirk'));
  await repositories.gameSheet().save(s('sh-1', ['a', 'b', 'c', 'd']));
  const file = await exportBackup();
  const serialised = JSON.stringify(file.envelope);

  const targetStorage = createInMemoryStorage();
  _overrideRepositoriesForTest({
    storage: targetStorage,
    player: createLocalPlayerRepository(targetStorage),
    gameSheet: createLocalGameSheetRepository(targetStorage),
    sheetGroup: createLocalSheetGroupRepository(targetStorage),
    settings: createLocalSettingsRepository(targetStorage),
  });
  await repositories.player().save(p('a', 'Anna-Target'));

  const parsed = parseExportFile(serialised);
  const local: LocalState = {
    players: await repositories.player().loadAll(),
    groups: [],
    sheets: [],
    settings: await repositories.settings().load(),
  };
  const plan = buildImportPlan(parsed, local);
  await applyImportPlan(plan, {
    settings: parsed.envelope.payload.settings ?? undefined,
  });

  const annaAfter = (await repositories.player().loadAll()).find((p) => p.id === 'a');
  expect(annaAfter?.playerName).toBe('Anna-Target');
});

describe('Sync-Verbindungen im Backup', () => {
  beforeEach(() => setSyncApiForTest(fakeApi()));

  function withSyncRepos() {
    const storage = createInMemoryStorage();
    _overrideRepositoriesForTest({
      storage,
      player: createLocalPlayerRepository(storage),
      gameSheet: createLocalGameSheetRepository(storage),
      sheetGroup: createLocalSheetGroupRepository(storage),
      settings: createLocalSettingsRepository(storage),
      syncState: createLocalSyncStateRepository(storage),
    });
  }
  const K1 = '11111111111111111111111111111111';
  const A1 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const KOLD = '22222222222222222222222222222222';
  const KENT = '33333333333333333333333333333333';
  const settings = {
    defaultStackingMode: BockStackingMode.doppelbock,
    language: 'de' as const,
    disabledSpecialPoints: [],
    displayName: null,
  };
  const state: SharedGroupState = {
    groupId: 'grp-1',
    groupKey: K1,
    adminToken: A1,
    lastSeq: 7,
    status: 'shared',
    versions: { 'sheet:sh-1': 3 },
    playerLinks: { gp1: { localPlayerId: 'a', groupName: 'Anna' } },
    gameOrder: { 'sh-1': ['x'] },
    pausedRecords: [],
    uploadComplete: false,
    pendingKey: null,
    serverCreated: true,
  };

  async function seedSource(): Promise<void> {
    withSyncRepos();
    await repositories.player().save(p('a', 'Anna'));
    await repositories.player().save(p('b', 'Ben'));
    await repositories.player().save(p('c', 'Carla'));
    await repositories.player().save(p('d', 'Dirk'));
    await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
    await repositories.gameSheet().save(s('sh-1', ['a', 'b', 'c', 'd'], 'grp-1'));
    await repositories.settings().save(settings);
    await repositories.syncState().saveGroup(state);
    await repositories.syncState().saveGroup({
      ...state,
      groupId: 'grp-ent',
      groupKey: KENT,
      status: 'unshared',
    });
  }

  test('Backup enthaelt Verbindung mit Admin-Token', async () => {
    await seedSource();
    const file = await exportBackup();
    expect(file.envelope.payload.syncGroups).toEqual([
      {
        groupId: 'grp-1',
        groupKey: K1,
        adminToken: A1,
        playerLinks: { gp1: { localPlayerId: 'a', groupName: 'Anna' } },
      },
    ]);
    expect(file.envelope.formatVersion).toBe(1);
  });

  test('Gruppen- und Bogen-Export (nicht Backup) enthalten keine Sync-Daten', async () => {
    await seedSource();
    const sheet = await exportSheet('sh-1');
    const group = await exportGroup('grp-1');
    expect('syncGroups' in sheet.envelope.payload).toBe(false);
    expect('syncGroups' in group.envelope.payload).toBe(false);
    expect(JSON.stringify(sheet.envelope)).not.toContain(K1);
    expect(JSON.stringify(group.envelope)).not.toContain(A1);
  });

  test('Parser nimmt Backups mit und ohne syncGroups an', async () => {
    await seedSource();
    const withSync = parseExportFile(JSON.stringify((await exportBackup()).envelope));
    expect(withSync.envelope.payload.syncGroups).toHaveLength(1);
    const raw = JSON.parse(JSON.stringify((await exportBackup()).envelope));
    delete raw.payload.syncGroups;
    const without = parseExportFile(JSON.stringify(raw));
    expect(without.envelope.payload.syncGroups).toBeUndefined();
  });

  test('Backup-Import sendet nichts und setzt lastSeq 0', async () => {
    await seedSource();
    const serialised = JSON.stringify((await exportBackup()).envelope);
    const raw = JSON.parse(serialised);
    // Zusaetzlicher Bogen der geteilten Gruppe nur in der Datei.
    raw.payload.sheets.push(JSON.parse(JSON.stringify(raw.payload.sheets[0])));
    raw.payload.sheets[1].id = 'sh-2';

    // Ziel: Gruppe schon geteilt mit anderem Stand und ungesendetem Ausgang.
    withSyncRepos();
    await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
    await repositories.syncState().saveGroup({ ...state, lastSeq: 5, groupKey: KOLD });
    await repositories.syncState().saveOutboxEntry({
      id: 'c1',
      groupId: 'grp-1',
      seqNo: 1,
      change: {
        clientChangeId: 'c1',
        kind: 'sheet',
        entityId: 'sh-1',
        sheetId: null,
        baseVersion: 1,
        expectedGameNumber: null,
        forceAppend: false,
        deleted: false,
        payload: {},
        deviceName: 'x',
      },
      decision: null,
      chainedTo: null,
    });

    const parsed = parseExportFile(JSON.stringify(raw));
    const plan = buildImportPlan(parsed, {
      players: await repositories.player().loadAll(),
      groups: await repositories.sheetGroup().loadAll(),
      sheets: await repositories.gameSheet().loadAll(),
      settings: await repositories.settings().load(),
    });
    expect(await countSyncOutboxDiscarded(parsed.envelope.payload.syncGroups!)).toBe(1);
    const result = await applyImportPlan(plan, {
      settings: parsed.envelope.payload.settings ?? undefined,
      syncGroups: parsed.envelope.payload.syncGroups,
    });

    expect(result.syncOutboxDiscarded).toBe(1);
    expect(result.sharedSheetsSkipped).toBe(2);
    expect(await repositories.gameSheet().loadAll()).toHaveLength(0);
    expect(await repositories.syncState().loadOutbox('grp-1')).toHaveLength(0);
    expect(await repositories.syncState().loadGroup('grp-1')).toEqual({
      groupId: 'grp-1',
      // Die Zielgruppe war schon geteilt: ihr Schluessel bleibt (Ruling 28 i).
      groupKey: KOLD,
      adminToken: A1,
      lastSeq: 0,
      status: 'shared',
      versions: {},
      playerLinks: { gp1: { localPlayerId: 'a', groupName: 'Anna' } },
      gameOrder: {},
      pausedRecords: [],
      uploadComplete: true,
      pendingKey: null,
      serverCreated: true,
    });
  });

  async function outboxFor(groupId: string, sheetId: string, gameId: string): Promise<void> {
    await repositories.syncState().saveOutboxEntry({
      id: `c-${gameId}`,
      groupId,
      seqNo: 1,
      change: {
        clientChangeId: `c-${gameId}`,
        kind: 'game',
        entityId: gameId,
        sheetId,
        baseVersion: 0,
        expectedGameNumber: 1,
        forceAppend: false,
        deleted: false,
        payload: {},
        deviceName: 'x',
      },
      decision: null,
      chainedTo: null,
    });
  }

  async function importInto(
    _unused?: undefined,
    rawEdit: (raw: any) => void = () => undefined,
  ) {
    const raw = JSON.parse(JSON.stringify((await exportBackup()).envelope));
    rawEdit(raw);
    return { raw };
  }

  async function apply(raw: unknown, mutate: (plan: ImportPlan) => ImportPlan = (x) => x) {
    const parsed = parseExportFile(JSON.stringify(raw));
    const plan = mutate(
      buildImportPlan(parsed, {
        players: await repositories.player().loadAll(),
        groups: await repositories.sheetGroup().loadAll(),
        sheets: await repositories.gameSheet().loadAll(),
        settings: await repositories.settings().load(),
      }),
    );
    return applyImportPlan(plan, {
      settings: parsed.envelope.payload.settings ?? undefined,
      syncGroups: parsed.envelope.payload.syncGroups,
    });
  }

  test('Backup-Import entfernt lokale Spiele verworfener gameAdds', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
    for (const id of ['a', 'b', 'c', 'd']) await repositories.player().save(p(id, id));
    const game = mkGame();
    await repositories.gameSheet().save({ ...sheetWith([game], 'sh-1'), groupId: 'grp-1' });
    await repositories.syncState().saveGroup({ ...state, gameOrder: {} });
    await outboxFor('grp-1', 'sh-1', game.id);

    const result = await apply(raw);
    expect(result.syncOutboxDiscarded).toBe(1);
    const sheet = (await repositories.gameSheet().load('sh-1'))!;
    expect([...allGames(sheet)]).toHaveLength(0);
  });

  test('Verbindung wird bei addCopy/mergeInto nicht uebernommen (syncGroupsSkipped)', async () => {
    await seedSource();
    const { raw } = await importInto();
    for (const kind of ['addCopy', 'mergeInto'] as const) {
      withSyncRepos();
      await repositories.sheetGroup().save(g('grp-local', 'Lokal'));
      await repositories.syncState().saveGroup({ ...state, groupId: 'grp-local', groupKey: KOLD });
      await outboxFor('grp-local', 'x', 'game-x');
      const result = await apply(raw, (plan) => ({
        ...plan,
        groups: plan.groups.map((d) => ({
          ...d,
          suggested:
            kind === 'addCopy' ? { kind: 'addCopy' } : { kind: 'mergeInto', localId: 'grp-local' },
        })),
      }));
      expect(result.syncGroupsSkipped).toBe(1);
      expect(result.syncOutboxDiscarded).toBe(0);
      expect(await repositories.syncState().loadGroup('grp-1')).toBeNull();
      expect((await repositories.syncState().loadGroup('grp-local'))!.groupKey).toBe(KOLD);
      const ids = (await repositories.syncState().loadOutbox('grp-local')).map((e) => e.id);
      expect(ids).toContain('c-game-x');
    }
  });

  test('playerLinks werden ueber playerRemap abgebildet', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    await repositories.player().save(p('z', 'Anna'));
    await apply(raw, (plan) => ({
      ...plan,
      players: plan.players.map((d) =>
        d.imported.id === 'a'
          ? { ...d, suggested: { kind: 'useLocal', localId: 'z' } }
          : d.imported.id === 'b'
            ? { ...d, suggested: { kind: 'skip' } }
            : d,
      ),
    }));
    const raw2 = JSON.parse(JSON.stringify(raw));
    expect(raw2.payload.syncGroups[0].playerLinks.gp1.localPlayerId).toBe('a');
    const st = (await repositories.syncState().loadGroup('grp-1'))!;
    expect(st.playerLinks['gp1']!.localPlayerId).toBe('z');
  });

  test('playerLinks uebersprungener Spieler entfallen', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    await apply(raw, (plan) => ({
      ...plan,
      players: plan.players.map((d) =>
        d.imported.id === 'a' ? { ...d, suggested: { kind: 'skip' } } : d,
      ),
    }));
    expect((await repositories.syncState().loadGroup('grp-1'))!.playerLinks).toEqual({});
  });

  test('Import laeuft im Gruppen-Lock', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    let release: () => void = () => undefined;
    const held = withGroupLock('grp-1', () => new Promise<void>((r) => (release = r)));
    const done = apply(raw);
    await new Promise((r) => setTimeout(r, 20));
    expect(await repositories.syncState().loadGroup('grp-1')).toBeNull();
    release();
    await held;
    await done;
    expect(await repositories.syncState().loadGroup('grp-1')).not.toBeNull();
  });

  test('ungueltige syncGroups-Eintraege werden uebersprungen', async () => {
    await seedSource();
    const { raw } = await importInto(undefined, (r) => {
      const ok = r.payload.syncGroups[0];
      r.payload.syncGroups = [
        ok,
        { ...ok, groupId: '__proto__' },
        { ...ok, groupId: 'x', groupKey: 'KEY' },
        { ...ok, groupId: 'y', adminToken: 'ADMIN' },
        { ...ok, groupId: 'w', playerLinks: { __proto__x: 1, constructor: { localPlayerId: 'a', groupName: 'n' } } },
      ];
    });
    const parsed = parseExportFile(JSON.stringify(raw));
    expect(parsed.envelope.payload.syncGroups!.map((x) => x.groupId)).toEqual(['grp-1', 'w']);
    expect(parsed.envelope.payload.syncGroups![1]!.playerLinks).toEqual({});
  });

  test('Export ohne noch nicht angelegte Gruppen', async () => {
    await seedSource();
    await repositories.syncState().saveGroup({ ...state, groupId: 'grp-half', serverCreated: false });
    const groups = (await exportBackup()).envelope.payload.syncGroups!;
    expect(groups.map((x) => x.groupId)).toEqual(['grp-1']);
  });

  test('Import behaelt Schluessel einer schon geteilten Zielgruppe', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
    await repositories.syncState().saveGroup({ ...state, groupKey: KOLD, adminToken: null });
    await apply(raw);
    const st = (await repositories.syncState().loadGroup('grp-1'))!;
    expect(st.groupKey).toBe(KOLD);
    expect(st.adminToken).toBeNull();
    expect(st.lastSeq).toBe(0);
  });

  test('countSyncOutboxDiscarded zaehlt vorab nur Gruppen mit gleicher ID', async () => {
    await seedSource();
    const { raw } = await importInto();
    withSyncRepos();
    await repositories.sheetGroup().save(g('grp-1', 'Stammtisch'));
    await outboxFor('grp-1', 'sh-1', 'g1');
    const parsed = parseExportFile(JSON.stringify(raw));
    const plan = buildImportPlan(parsed, {
      players: [],
      groups: await repositories.sheetGroup().loadAll(),
      sheets: [],
      settings: await repositories.settings().load(),
    });
    const sg = parsed.envelope.payload.syncGroups!;
    expect(await countSyncOutboxDiscarded(sg, plan)).toBe(1);
    const copy = { ...plan, groups: plan.groups.map((d) => ({ ...d, suggested: { kind: 'addCopy' as const } })) };
    expect(await countSyncOutboxDiscarded(sg, copy)).toBe(0);
  });
});
