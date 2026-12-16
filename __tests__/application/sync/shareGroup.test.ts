import { repositories } from '@/application/stores/repositories';
import {
  checkShareable,
  inviteLink,
  newSecret,
  resumeShare,
  ShareCheckError,
  shareGroup,
  webJoinLink,
} from '@/application/sync/shareGroup';
import { SyncOfflineError } from '@/data/sync/syncApi';
import type {
  ChangeRecord,
  CreateGroupRequest,
  CreateGroupResponse,
} from '@/data/sync/syncApiTypes';
import type { OutboxEntry } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { GroupType } from '@/domain/models/groupType';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { fakeApi, mkGame, resetSeq, setupRepos, sheetWith, type FakeApi } from './_syncFixtures';

const GROUP: SheetGroup = {
  id: 'grp',
  name: 'Stammtisch',
  type: GroupType.season,
  createdAt: new Date('2026-12-01T10:00:00.000Z'),
  updatedAt: new Date('2026-12-01T10:00:00.000Z'),
  dirty: false,
};

interface ServerApi extends FakeApi {
  createGroup: jest.Mock<Promise<CreateGroupResponse>, [CreateGroupRequest]>;
  /** Vom "Server" angelegte Gruppen (Schluessel -> Anfangsdaten). */
  created: Map<string, CreateGroupRequest>;
}

/** Fake-Server: Anlegen ist wiederholbar (gleiches Paar = alte Antwort), Pull liefert `initial`. */
function serverApi(): ServerApi {
  const api = fakeApi() as ServerApi;
  const created = new Map<string, CreateGroupRequest>();
  api.created = created;
  api.createGroup = jest.fn(async (req: CreateGroupRequest) => {
    const prev = created.get(req.groupKey);
    if (prev === undefined) created.set(req.groupKey, req);
    const n = (prev ?? req).initial.length;
    return { groupKey: req.groupKey, adminToken: req.adminToken, seq: n };
  });
  api.pullAll.mockImplementation(async (key: string, after: number) => {
    const req = created.get(key);
    const changes: ChangeRecord[] = (req?.initial ?? []).map((c, i) => ({
      seq: i + 1,
      kind: c.kind,
      entityId: c.entityId,
      sheetId: c.sheetId,
      version: 1,
      deleted: false,
      payload: c.payload,
      deviceName: c.deviceName,
      at: '2026-12-16T10:00:00.000Z',
    }));
    return { seq: changes.length, changes: changes.filter((c) => c.seq > after) };
  });
  return api;
}

let api: ServerApi;

beforeEach(async () => {
  resetSeq();
  await setupRepos();
  await repositories.rawSheetGroup().save(GROUP);
  await repositories.settings().save({
    ...(await repositories.settings().load()),
    displayName: 'Anna',
  });
  api = serverApi();
});

async function outbox(): Promise<readonly OutboxEntry[]> {
  return repositories.syncState().loadOutbox('grp');
}

function games(n: number): Game[] {
  return Array.from({ length: n }, () => mkGame());
}

function gameAdds(entries: readonly OutboxEntry[]): [string, number | null][] {
  return entries
    .filter((e) => e.change.kind === 'game')
    .map((e) => [e.change.entityId, e.change.expectedGameNumber]);
}

describe('checkShareable', () => {
  test('doppelte Namen (Anna/anna ) -> duplicateNames', async () => {
    const player = repositories.player();
    await player.save({ id: 'l5', playerName: 'Anna', firstName: null, lastName: null });
    await player.save({ id: 'l6', playerName: 'anna ', firstName: null, lastName: null });
    await repositories
      .rawGameSheet()
      .save({ ...sheetWith([]), playerIds: ['l1', 'l2', 'l5', 'l6'] });

    expect(await checkShareable('grp')).toEqual([
      { kind: 'duplicateNames', names: ['Anna', 'anna '] },
    ]);
  });

  test('Bogen mit 101 Spielen -> sheetTooLong', async () => {
    await repositories.rawGameSheet().save({ ...sheetWith(games(101)), title: 'Lang' });
    expect(await checkShareable('grp')).toEqual([
      { kind: 'sheetTooLong', sheetId: 'sh1', title: 'Lang', games: 101 },
    ]);
  });

  test('mehr als 50 Boegen -> tooManySheets', async () => {
    for (let i = 0; i < 51; i++) await repositories.rawGameSheet().save(sheetWith([], `s${i}`));
    expect(await checkShareable('grp')).toEqual([{ kind: 'tooManySheets', count: 51 }]);
  });

  test('ohne Anzeigename -> noDisplayName', async () => {
    await repositories.settings().save({
      ...(await repositories.settings().load()),
      displayName: '  ',
    });
    await repositories.rawGameSheet().save(sheetWith([]));
    expect(await checkShareable('grp')).toEqual([{ kind: 'noDisplayName' }]);
  });

  test('teilbare Gruppe -> keine Probleme', async () => {
    await repositories.rawGameSheet().save(sheetWith(games(3)));
    expect(await checkShareable('grp')).toEqual([]);
  });
});

describe('Links und Schluessel', () => {
  test("inviteLink(key) === 'https://mein-naechster-urlaub.de/g/' + key", () => {
    expect(inviteLink('abc')).toBe('https://mein-naechster-urlaub.de/g/abc');
    expect(webJoinLink('abc')).toBe(
      'https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=abc',
    );
  });

  test('newSecret liefert 32 kleine Hex-Zeichen, zufaellig', () => {
    const a = newSecret();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newSecret()).not.toBe(a);
  });
});

describe('shareGroup', () => {
  test('shareGroup legt Gruppe an und stellt Spiele in den Ausgang', async () => {
    const gs = games(5);
    await repositories.rawGameSheet().save(sheetWith(gs));

    const { inviteLink: link } = await shareGroup('grp', api);

    expect(api.createGroup).toHaveBeenCalledTimes(1);
    const req = api.createGroup.mock.calls[0]![0];
    expect(req.groupKey).toMatch(/^[0-9a-f]{32}$/);
    expect(req.adminToken).toMatch(/^[0-9a-f]{32}$/);
    expect(req.adminToken).not.toBe(req.groupKey);
    expect(req.name).toBe('Stammtisch');
    expect(req.deviceName).toBe('Anna');
    expect(req.initial.map((c) => c.kind)).toEqual([
      'group',
      'player',
      'player',
      'player',
      'player',
      'sheet',
    ]);
    expect(req.initial.every((c) => c.baseVersion === 0)).toBe(true);
    expect(link).toBe(inviteLink(req.groupKey));

    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.groupKey).toBe(req.groupKey);
    expect(state.adminToken).toBe(req.adminToken);
    expect(state.serverCreated).toBe(true);
    expect(state.uploadComplete).toBe(false);
    expect(state.status).toBe('shared');
    expect(state.versions['group:grp']).toBe(1);
    expect(state.versions['sheet:sh1']).toBe(1);
    // Gruppen-Spieler-IDs sind neu, nicht die lokalen.
    const linked = Object.entries(state.playerLinks);
    expect(linked.map(([, l]) => l.localPlayerId).sort()).toEqual(['l1', 'l2', 'l3', 'l4']);
    expect(linked.map(([, l]) => l.groupName).sort()).toEqual([
      'Spieler 1',
      'Spieler 2',
      'Spieler 3',
      'Spieler 4',
    ]);
    for (const [gid] of linked) {
      expect(gid).not.toMatch(/^l\d$/);
      expect(state.versions[`player:${gid}`]).toBe(1);
    }
    expect(JSON.stringify(req)).not.toMatch(/"l[1-4]"/);

    const out = await outbox();
    expect(gameAdds(out)).toEqual(gs.map((g, i) => [g.id, i + 1]));
    expect(out.every((e) => e.change.baseVersion === 0 && e.change.sheetId === 'sh1')).toBe(true);
  });

  test('Boegen, die nicht in 256 KB passen, gehen als sheetUpsert in den Ausgang', async () => {
    const title = 'x'.repeat(12000);
    for (let i = 0; i < 30; i++) {
      await repositories.rawGameSheet().save({
        ...sheetWith([], `s${String(i).padStart(2, '0')}`),
        title,
        createdAt: new Date(Date.UTC(2026, 0, 1 + i)),
      });
    }
    await shareGroup('grp', api);

    const req = api.createGroup.mock.calls[0]![0];
    expect(new TextEncoder().encode(JSON.stringify(req)).length).toBeLessThanOrEqual(250000);
    const initialSheets = req.initial.filter((c) => c.kind === 'sheet').map((c) => c.entityId);
    expect(initialSheets.length).toBeGreaterThan(10);
    expect(initialSheets.length).toBeLessThan(30);
    const rest = (await outbox()).map((e) => e.change);
    expect(rest.every((c) => c.kind === 'sheet' && c.baseVersion === 0)).toBe(true);
    expect([...initialSheets, ...rest.map((c) => c.entityId)].sort()).toEqual(
      Array.from({ length: 30 }, (_, i) => `s${String(i).padStart(2, '0')}`),
    );
  });

  test('Abbruch nach createGroup und erneuter Aufruf nutzt dieselben Schluessel', async () => {
    const gs = games(3);
    await repositories.rawGameSheet().save(sheetWith(gs));
    // Server legt an, die Antwort geht verloren.
    const orig = api.createGroup.getMockImplementation()!;
    api.createGroup.mockImplementationOnce(async (req) => {
      await orig(req);
      throw new SyncOfflineError();
    });
    await expect(shareGroup('grp', api)).rejects.toThrow(SyncOfflineError);
    const pending = (await repositories.syncState().loadGroup('grp'))!;
    expect(pending.serverCreated).toBe(false);
    expect(pending.uploadComplete).toBe(false);

    // Vor dem Fortsetzen kommt lokal ein Bogen hinzu (erfasst, da Gruppe schon "geteilt").
    const g2 = mkGame();
    await repositories.gameSheet().save({
      ...sheetWith([g2], 'sh2'),
      createdAt: new Date('2027-01-01T00:00:00.000Z'),
    });

    await resumeShare('grp', api);

    const [first, second] = api.createGroup.mock.calls.map((c) => c[0]);
    expect(second!.groupKey).toBe(first!.groupKey);
    expect(second!.adminToken).toBe(first!.adminToken);
    expect(api.pullAll).toHaveBeenCalledWith(first!.groupKey, 0);

    const state = (await repositories.syncState().loadGroup('grp'))!;
    expect(state.serverCreated).toBe(true);
    expect(state.groupKey).toBe(first!.groupKey);
    expect(state.versions['sheet:sh1']).toBe(1);
    // sh2 war nicht im (alten) initial: muss hochgeladen werden.
    expect(state.versions['sheet:sh2']).toBeUndefined();
    expect(state.lastSeq).toBe(first!.initial.length);

    const out = await outbox();
    const sheets = out.filter((e) => e.change.kind === 'sheet').map((e) => e.change);
    expect(sheets.map((c) => [c.entityId, c.baseVersion])).toEqual([['sh2', 0]]);
    expect(gameAdds(out)).toEqual([...gs.map((g, i) => [g.id, i + 1]), [g2.id, 1]]);
  });

  test('offline bei createGroup, lokale Aenderung vor dem Fortsetzen -> kein doppeltes gameAdd', async () => {
    const gs = games(2);
    const sheet = sheetWith(gs);
    await repositories.rawGameSheet().save(sheet);
    api.createGroup.mockRejectedValueOnce(new SyncOfflineError());
    await expect(shareGroup('grp', api)).rejects.toThrow(SyncOfflineError);
    expect(api.created.size).toBe(0);

    // Offline weitergespielt: das Spiel wird erfasst (Ausgang), Server kennt noch nichts.
    const g3 = mkGame();
    await repositories.gameSheet().save(sheetWith([...gs, g3]));
    expect((await outbox()).length).toBeGreaterThan(0);

    await resumeShare('grp', api);

    const out = await outbox();
    expect(gameAdds(out)).toEqual([...gs, g3].map((g, i) => [g.id, i + 1]));
    const keys = out.map((e) => `${e.change.kind}:${e.change.entityId}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect((await repositories.syncState().loadGroup('grp'))!.serverCreated).toBe(true);
  });

  test('resumeShare tut nichts bei fertig angelegter Gruppe', async () => {
    await repositories.rawGameSheet().save(sheetWith([]));
    await shareGroup('grp', api);
    await resumeShare('grp', api);
    expect(api.createGroup).toHaveBeenCalledTimes(1);
  });

  test('Probleme verhindern das Teilen', async () => {
    await repositories.rawGameSheet().save(sheetWith(games(101)));
    await expect(shareGroup('grp', api)).rejects.toThrow(ShareCheckError);
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
  });

  test('zu lange Notiz verhindert das Teilen ohne etwas zu speichern', async () => {
    const long = { ...mkGame(), note: 'n'.repeat(20000) };
    await repositories.rawGameSheet().save(sheetWith([mkGame(), long]));

    expect(await checkShareable('grp')).toEqual([
      { kind: 'payloadTooLarge', sheetId: 'sh1', gameId: long.id },
    ]);
    await expect(shareGroup('grp', api)).rejects.toThrow(ShareCheckError);
    expect(api.createGroup).not.toHaveBeenCalled();
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
    expect(await outbox()).toEqual([]);
  });

  test('Spiel mit unbekanntem Spieler verhindert das Teilen', async () => {
    const bad = { ...mkGame(), rePlayerIds: ['l1', 'fremd'] };
    await repositories.rawGameSheet().save(sheetWith([bad]));

    expect(await checkShareable('grp')).toEqual([
      { kind: 'unknownPlayer', sheetId: 'sh1', gameId: bad.id },
    ]);
    await expect(shareGroup('grp', api)).rejects.toThrow(ShareCheckError);
    expect(await repositories.syncState().loadGroup('grp')).toBeNull();
  });

  test('Fortsetzen loescht auf dem Server einen inzwischen lokal geloeschten Bogen', async () => {
    await repositories.rawGameSheet().save(sheetWith([mkGame()]));
    await repositories.rawGameSheet().save({
      ...sheetWith([], 'sh2'),
      createdAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    const orig = api.createGroup.getMockImplementation()!;
    api.createGroup.mockImplementationOnce(async (req) => {
      await orig(req);
      throw new SyncOfflineError();
    });
    await expect(shareGroup('grp', api)).rejects.toThrow(SyncOfflineError);
    const firstInitial = [...api.created.values()][0]!.initial;
    expect(firstInitial.map((c) => c.entityId)).toContain('sh2');

    // Lokal geloescht (erfasstes sheetDelete wird beim Fortsetzen mit dem Ausgang verworfen).
    await repositories.gameSheet().delete('sh2');
    await resumeShare('grp', api);

    const sheets = (await outbox()).filter((e) => e.change.kind === 'sheet').map((e) => e.change);
    expect(sheets.map((c) => [c.entityId, c.deleted, c.baseVersion, c.payload])).toEqual([
      ['sh2', true, 1, null],
    ]);
  });

  test('Vor- und Nachname stehen in keinem gesendeten Payload', async () => {
    const player = repositories.player();
    for (const p of await player.loadAll()) {
      await player.save({ ...p, firstName: 'Vorgeheim', lastName: 'Nachgeheim' });
    }
    await repositories.rawGameSheet().save(sheetWith(games(2)));
    await repositories.rawGameSheet().save({
      ...sheetWith([], 'sh2'),
      substitutions: [{ substituteId: 'l4', mainPlayerId: 'l1' }],
    });
    await shareGroup('grp', api);

    const sent = JSON.stringify([api.createGroup.mock.calls, await outbox()]);
    expect(sent).not.toContain('Vorgeheim');
    expect(sent).not.toContain('Nachgeheim');
    expect(sent).toContain('Spieler 1');
  });
});
