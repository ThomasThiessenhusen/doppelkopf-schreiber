import { createInMemoryStorage } from './_inMemoryStorage';
import { createLocalSyncStateRepository } from '@/data/sync/syncStateRepository';
import {
  sharedGroupStateFromJson,
  sharedGroupStateToJson,
  type OutboxEntry,
  type SharedGroupState,
} from '@/data/sync/syncState';
import type { ChangeInput } from '@/data/sync/syncApiTypes';

function change(id: string): ChangeInput {
  return {
    clientChangeId: id,
    kind: 'game',
    entityId: 'g-' + id,
    sheetId: 's1',
    baseVersion: 0,
    expectedGameNumber: 1,
    forceAppend: false,
    deleted: false,
    payload: { a: 1 },
    deviceName: 'Anna',
  };
}

function entry(id: string, groupId: string, seqNo: number): OutboxEntry {
  return { id, groupId, seqNo, change: change(id), decision: null, chainedTo: null };
}

function group(): SharedGroupState {
  return {
    groupId: 'grp1',
    groupKey: 'a'.repeat(32),
    adminToken: 'b'.repeat(32),
    lastSeq: 7,
    status: 'shared',
    versions: { 'game:g1': 3, 'player:p1': 1 },
    playerLinks: { p1: { localPlayerId: 'lp1', groupName: 'Berta' } },
    gameOrder: { s1: ['g1', 'g2'] },
    pausedRecords: [
      {
        seq: 5,
        kind: 'game',
        entityId: 'g9',
        sheetId: 's1',
        version: 2,
        deleted: false,
        payload: { x: 1 },
        deviceName: 'Carl',
        at: '2026-12-16T10:00:00Z',
      },
    ],
    uploadComplete: true,
    pendingKey: 'c'.repeat(32),
    serverCreated: false,
  };
}

describe('syncState', () => {
  test('SharedGroupState JSON-Rundreise erhaelt alle Felder', () => {
    const s = group();
    expect(sharedGroupStateFromJson(sharedGroupStateToJson(s))).toEqual(s);
    const s2: SharedGroupState = { ...s, adminToken: null, pendingKey: null, status: 'unshared' };
    expect(sharedGroupStateFromJson(sharedGroupStateToJson(s2))).toEqual(s2);
  });

  test('serverCreated fehlt im JSON -> true (vor Task 9 geteilte Gruppen)', () => {
    const { serverCreated: _s, ...json } = sharedGroupStateToJson(group());
    expect(sharedGroupStateFromJson(json).serverCreated).toBe(true);
  });
});

describe('SyncStateRepository', () => {
  test('Gruppe speichern, laden, alle laden, loeschen', async () => {
    const repo = createLocalSyncStateRepository(createInMemoryStorage());
    expect(await repo.loadGroup('grp1')).toBeNull();
    await repo.saveGroup(group());
    expect(await repo.loadGroup('grp1')).toEqual(group());
    expect(await repo.loadAllGroups()).toEqual([group()]);
    await repo.deleteGroup('grp1');
    expect(await repo.loadGroup('grp1')).toBeNull();
  });

  test('loadOutbox liefert Eintraege einer Gruppe nach seqNo sortiert', async () => {
    const repo = createLocalSyncStateRepository(createInMemoryStorage());
    await repo.saveOutboxEntry(entry('c3', 'grp1', 3));
    await repo.saveOutboxEntry(entry('c1', 'grp1', 1));
    await repo.saveOutboxEntry(entry('x', 'other', 2));
    await repo.saveOutboxEntry(entry('c2', 'grp1', 2));
    const list = await repo.loadOutbox('grp1');
    expect(list.map((e) => e.id)).toEqual(['c1', 'c2', 'c3']);
  });

  test('Ausgang ueberlebt Neuladen', async () => {
    const storage = createInMemoryStorage();
    const e: OutboxEntry = {
      ...entry('c1', 'grp1', 1),
      decision: { kind: 'numberTaken', currentGameNumber: 4, byDevice: null },
      chainedTo: 'c0',
    };
    await createLocalSyncStateRepository(storage).saveOutboxEntry(e);
    expect(await createLocalSyncStateRepository(storage).loadOutbox('grp1')).toEqual([e]);
  });

  test('abgelehnter Eintrag ueberlebt Neuladen', async () => {
    const storage = createInMemoryStorage();
    const e: OutboxEntry = {
      ...entry('c1', 'grp1', 1),
      decision: { kind: 'rejected', error: 'limit_exceeded' },
    };
    await createLocalSyncStateRepository(storage).saveOutboxEntry(e);
    expect(await createLocalSyncStateRepository(storage).loadOutbox('grp1')).toEqual([e]);
  });

  test('deleteOutboxEntry entfernt den Eintrag', async () => {
    const repo = createLocalSyncStateRepository(createInMemoryStorage());
    await repo.saveOutboxEntry(entry('c1', 'grp1', 1));
    await repo.deleteOutboxEntry('c1');
    expect(await repo.loadOutbox('grp1')).toEqual([]);
  });
});
