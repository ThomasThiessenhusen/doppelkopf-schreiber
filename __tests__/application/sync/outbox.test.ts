import {
  applyPushResults,
  nextBatch,
  opsToEntries,
  resolveNumberTaken,
  resolveVersionConflict,
} from '@/application/sync/outbox';
import { PayloadTooLargeError, UnknownPlayerError } from '@/application/sync/payloads';
import type { ChangeInput, ChangeResult, PushResponse } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import { createLocalSyncStateRepository } from '@/data/sync/syncStateRepository';
import { createGame, WinnerSide, type Game } from '@/domain/models/game';
import { createGameSheet } from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';
import { createInMemoryStorage } from '../../data/_inMemoryStorage';

const PLAYERS = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id }) as unknown as Player);
const TO_GROUP = new Map([
  ['p1', 'g1'],
  ['p2', 'g2'],
  ['p3', 'g3'],
  ['p4', 'g4'],
]);

function state(over: Partial<SharedGroupState> = {}): SharedGroupState {
  return {
    groupId: 'grp',
    groupKey: 'k',
    adminToken: null,
    lastSeq: 0,
    status: 'shared',
    versions: {},
    playerLinks: {},
    gameOrder: {},
    pausedRecords: [],
    uploadComplete: true,
    pendingKey: null,
    ...over,
  };
}

function game(note: string | null = null): Game {
  return createGame({
    rePlayerIds: ['p1', 'p2'],
    contraPlayerIds: ['p3', 'p4'],
    winner: WinnerSide.re,
    flagCodes: [],
    note,
    playedAt: new Date('2026-12-01T18:00:00.000Z'),
  });
}

const CTX = {
  deviceName: 'Handy',
  nextSeqNo: 1,
  localGameCount: () => 1,
  toGroup: TO_GROUP,
};

function change(over: Partial<ChangeInput>): ChangeInput {
  return {
    clientChangeId: 'c',
    kind: 'game',
    entityId: 'e',
    sheetId: 's1',
    baseVersion: 0,
    expectedGameNumber: 1,
    forceAppend: false,
    deleted: false,
    payload: {},
    deviceName: 'Handy',
    ...over,
  };
}

function entry(seqNo: number, over: Partial<ChangeInput> = {}, decision: OutboxEntry['decision'] = null): OutboxEntry {
  const id = over.clientChangeId ?? `c${seqNo}`;
  return {
    id,
    groupId: 'grp',
    seqNo,
    change: change({ clientChangeId: id, entityId: `e${seqNo}`, ...over }),
    decision,
  };
}

function res(id: string, over: Partial<ChangeResult>): ChangeResult {
  return {
    clientChangeId: id,
    status: 'applied',
    seq: 1,
    version: 1,
    currentGameNumber: null,
    ...over,
  };
}

function push(...results: ChangeResult[]): PushResponse {
  return { seq: 10, results };
}

describe('opsToEntries', () => {
  test('gameAdd: baseVersion 0, erwartete Nummer aus localGameCount', () => {
    const g = game();
    const [e] = opsToEntries(state(), [{ kind: 'gameAdd', sheetId: 's1', game: g }], {
      ...CTX,
      nextSeqNo: 7,
      localGameCount: (sheetId) => (sheetId === 's1' ? 3 : 0),
    });
    expect(e!.seqNo).toBe(7);
    expect(e!.groupId).toBe('grp');
    expect(e!.id).toBe(e!.change.clientChangeId);
    expect(e!.decision).toBeNull();
    expect(e!.change).toMatchObject({
      kind: 'game',
      entityId: g.id,
      sheetId: 's1',
      baseVersion: 0,
      expectedGameNumber: 3,
      forceAppend: false,
      deleted: false,
      deviceName: 'Handy',
    });
  });

  test('gameUpdate und gameDelete nehmen baseVersion aus versions', () => {
    const g = game();
    const st = state({ versions: { [`game:${g.id}`]: 4, 'game:x': 2 } });
    const [upd, del] = opsToEntries(
      st,
      [
        { kind: 'gameUpdate', sheetId: 's1', game: g },
        { kind: 'gameDelete', sheetId: 's1', gameId: 'x' },
      ],
      CTX,
    );
    expect(upd!.change).toMatchObject({ baseVersion: 4, expectedGameNumber: null, deleted: false });
    expect(del!.change).toMatchObject({
      kind: 'game',
      entityId: 'x',
      sheetId: 's1',
      baseVersion: 2,
      deleted: true,
      payload: null,
    });
    expect([upd!.seqNo, del!.seqNo]).toEqual([1, 2]);
  });

  test('sheetUpsert und sheetDelete', () => {
    const sheet = createGameSheet({ players: PLAYERS, title: 'Abend' });
    const st = state({ versions: { [`sheet:${sheet.id}`]: 3 } });
    const [up, del] = opsToEntries(
      st,
      [
        { kind: 'sheetUpsert', sheet },
        { kind: 'sheetDelete', sheetId: sheet.id },
      ],
      CTX,
    );
    expect(up!.change).toMatchObject({ kind: 'sheet', entityId: sheet.id, sheetId: null, baseVersion: 3 });
    expect((up!.change.payload as { title: string }).title).toBe('Abend');
    expect(del!.change).toMatchObject({ kind: 'sheet', deleted: true, payload: null, baseVersion: 3 });
  });

  test('unbekannter Spieler und zu grosser Payload werden durchgereicht', () => {
    const big = game('x'.repeat(17000));
    expect(() => opsToEntries(state(), [{ kind: 'gameAdd', sheetId: 's1', game: big }], CTX)).toThrow(
      PayloadTooLargeError,
    );
    expect(() =>
      opsToEntries(state(), [{ kind: 'gameAdd', sheetId: 's1', game: game() }], {
        ...CTX,
        toGroup: new Map(),
      }),
    ).toThrow(UnknownPlayerError);
  });
});

describe('nextBatch', () => {
  test('liefert hoechstens 20 in seqNo-Reihenfolge', () => {
    const entries = Array.from({ length: 25 }, (_, i) => entry(25 - i, { kind: 'player', sheetId: null }));
    const batch = nextBatch(entries);
    expect(batch).toHaveLength(20);
    expect(batch.map((e) => e.seqNo)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  test('drei offline eingetragene Spiele warten hintereinander', () => {
    const taken = entry(1, { sheetId: 's1' }, { kind: 'numberTaken', currentGameNumber: 2, byDevice: null });
    const second = entry(2, { sheetId: 's1' });
    const third = entry(3, { sheetId: 's1' });
    const other = entry(4, { sheetId: 's2' });
    expect(nextBatch([taken, second, third, other]).map((e) => e.seqNo)).toEqual([4]);
  });

  test('Eintraege mit Entscheidung werden nie gesendet; Updates bleiben frei', () => {
    const taken = entry(1, { sheetId: 's1' }, { kind: 'numberTaken', currentGameNumber: 2, byDevice: null });
    const upd = entry(2, { sheetId: 's1', baseVersion: 2, expectedGameNumber: null });
    expect(nextBatch([taken, upd]).map((e) => e.seqNo)).toEqual([2]);
  });
});

describe('applyPushResults', () => {
  test('duplicate entfernt den Eintrag und setzt die Version', () => {
    const e = entry(1, { entityId: 'g9', sheetId: 's1' });
    const out = applyPushResults(state(), [e], push(res(e.id, { status: 'duplicate', version: 1 })));
    expect(out.remove).toEqual([e.id]);
    expect(out.update).toEqual([]);
    expect(out.state.versions['game:g9']).toBe(1);
    expect(out.state.gameOrder['s1']).toEqual(['g9']);
  });

  test('gameAdd haengt nur einmal an gameOrder an', () => {
    const e = entry(1, { entityId: 'g9', sheetId: 's1' });
    const st = state({ gameOrder: { s1: ['g1', 'g9'] } });
    const out = applyPushResults(st, [e], push(res(e.id, {})));
    expect(out.state.gameOrder['s1']).toEqual(['g1', 'g9']);
    expect(st.gameOrder['s1']).toEqual(['g1', 'g9']);
  });

  test('applied gameDelete entfernt aus gameOrder', () => {
    const e = entry(1, { entityId: 'g9', sheetId: 's1', baseVersion: 1, deleted: true, payload: null, expectedGameNumber: null });
    const out = applyPushResults(state({ gameOrder: { s1: ['g1', 'g9'] } }), [e], push(res(e.id, { version: 2 })));
    expect(out.state.gameOrder['s1']).toEqual(['g1']);
    expect(out.state.versions['game:g9']).toBe(2);
  });

  test('number_taken setzt decision mit currentGameNumber', () => {
    const e = entry(1);
    const out = applyPushResults(
      state(),
      [e],
      push(res(e.id, { status: 'number_taken', version: null, currentGameNumber: 4 })),
    );
    expect(out.remove).toEqual([]);
    expect(out.update).toEqual([
      { ...e, decision: { kind: 'numberTaken', currentGameNumber: 4, byDevice: null } },
    ]);
  });

  test('version_conflict bei group erzeugt Eintrag mit neuer baseVersion', () => {
    const e = entry(1, { kind: 'group', entityId: 'grp', sheetId: null, baseVersion: 1, expectedGameNumber: null });
    const out = applyPushResults(state(), [e], push(res(e.id, { status: 'version_conflict', version: 5 })));
    expect(out.remove).toEqual([e.id]);
    expect(out.update).toHaveLength(1);
    const n = out.update[0]!;
    expect(n.id).not.toBe(e.id);
    expect(n.id).toBe(n.change.clientChangeId);
    expect(n.seqNo).toBe(1);
    expect(n.change.baseVersion).toBe(5);
    expect(n.change.payload).toEqual(e.change.payload);
    expect(n.decision).toBeNull();
  });

  test('version_conflict: bei mehreren Eintraegen derselben Entitaet gilt der letzte', () => {
    const a = entry(1, { kind: 'player', entityId: 'pl', sheetId: null, baseVersion: 1, expectedGameNumber: null, payload: { playerName: 'A' } });
    const b = entry(2, { kind: 'player', entityId: 'pl', sheetId: null, baseVersion: 1, expectedGameNumber: null, payload: { playerName: 'B' } });
    const out = applyPushResults(
      state(),
      [a, b],
      push(
        res(a.id, { status: 'version_conflict', version: 5 }),
        res(b.id, { status: 'version_conflict', version: 5 }),
      ),
    );
    expect(out.remove.sort()).toEqual([a.id, b.id].sort());
    expect(out.update).toHaveLength(1);
    expect(out.update[0]!.change.payload).toEqual({ playerName: 'B' });
  });

  test('version_conflict bei sheet/game wird zur Entscheidung', () => {
    const e = entry(1, { baseVersion: 1, expectedGameNumber: null });
    const out = applyPushResults(state(), [e], push(res(e.id, { status: 'version_conflict', version: 6 })));
    expect(out.remove).toEqual([]);
    expect(out.update).toEqual([{ ...e, decision: { kind: 'versionConflict', serverVersion: 6 } }]);
  });
});

describe('Entscheidungen', () => {
  const taken = entry(1, {}, { kind: 'numberTaken', currentGameNumber: 2, byDevice: null });

  test('resolveNumberTaken append vergibt neue clientChangeId', () => {
    const n = resolveNumberTaken(taken, 'append', 3)!;
    expect(n.id).not.toBe(taken.id);
    expect(n.id).toBe(n.change.clientChangeId);
    expect(n.change.expectedGameNumber).toBe(3);
    expect(n.decision).toBeNull();
    expect(n.seqNo).toBe(taken.seqNo);
    expect(resolveNumberTaken(taken, 'discard', 3)).toBeNull();
  });

  test('resolveVersionConflict resend / takeServer', () => {
    const c = entry(1, { baseVersion: 1 }, { kind: 'versionConflict', serverVersion: 6 });
    const n = resolveVersionConflict(c, 'resend', 6)!;
    expect(n.change.baseVersion).toBe(6);
    expect(n.id).not.toBe(c.id);
    expect(n.id).toBe(n.change.clientChangeId);
    expect(n.decision).toBeNull();
    expect(resolveVersionConflict(c, 'takeServer', 6)).toBeNull();
  });
});

describe('Persistenz', () => {
  test('Ausgang ueberlebt Neuladen', async () => {
    const storage = createInMemoryStorage();
    const repo = createLocalSyncStateRepository(storage);
    const ops = opsToEntries(
      state(),
      [
        { kind: 'gameAdd', sheetId: 's1', game: game() },
        { kind: 'gameAdd', sheetId: 's1', game: game() },
      ],
      CTX,
    );
    for (const e of ops) await repo.saveOutboxEntry(e);
    const sent = nextBatch(await repo.loadOutbox('grp'));
    // Antwort geht verloren: nichts wird entfernt; nach Neuladen wieder dieselben Eintraege
    const reloaded = createLocalSyncStateRepository(storage);
    const again = nextBatch(await reloaded.loadOutbox('grp'));
    expect(again.map((e) => e.change.clientChangeId)).toEqual(sent.map((e) => e.change.clientChangeId));
    expect(again).toHaveLength(2);
  });
});
