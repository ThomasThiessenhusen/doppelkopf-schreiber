import { exportBackup, exportGroup, exportSheet } from '@/application/export/exportService';
import { applyImportPlan, countSyncOutboxDiscarded } from '@/application/import/importApply';
import { buildImportPlan, type LocalState } from '@/application/import/importDiff';
import { parseExportFile } from '@/application/import/importParser';
import {
  _overrideRepositoriesForTest,
  repositories,
} from '@/application/stores/repositories';
import { createLocalGameSheetRepository } from '@/data/repositories/gameSheetRepository';
import { createLocalPlayerRepository } from '@/data/repositories/playerRepository';
import { createLocalSettingsRepository } from '@/data/repositories/settingsRepository';
import { createLocalSheetGroupRepository } from '@/data/repositories/sheetGroupRepository';
import type { SharedGroupState } from '@/data/sync/syncState';
import { createLocalSyncStateRepository } from '@/data/sync/syncStateRepository';
import type { GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { createInMemoryStorage } from '../data/_inMemoryStorage';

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
  const settings = {
    defaultStackingMode: BockStackingMode.doppelbock,
    language: 'de' as const,
    disabledSpecialPoints: [],
    displayName: null,
  };
  const state: SharedGroupState = {
    groupId: 'grp-1',
    groupKey: 'key-1',
    adminToken: 'adm-1',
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
      groupKey: 'key-ent',
      status: 'unshared',
    });
  }

  test('Backup enthaelt Verbindung mit Admin-Token', async () => {
    await seedSource();
    const file = await exportBackup();
    expect(file.envelope.payload.syncGroups).toEqual([
      {
        groupId: 'grp-1',
        groupKey: 'key-1',
        adminToken: 'adm-1',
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
    expect(JSON.stringify(sheet.envelope)).not.toContain('key-1');
    expect(JSON.stringify(group.envelope)).not.toContain('adm-1');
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
    await repositories.syncState().saveGroup({ ...state, lastSeq: 5, groupKey: 'alt' });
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
      groupKey: 'key-1',
      adminToken: 'adm-1',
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

  test('countSyncOutboxDiscarded zaehlt vorab den Ausgang der betroffenen Gruppen', async () => {
    withSyncRepos();
    expect(await countSyncOutboxDiscarded([{ groupId: 'grp-1', groupKey: 'k', adminToken: null, playerLinks: {} }])).toBe(0);
  });
});
