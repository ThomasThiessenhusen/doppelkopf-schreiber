import { applyRemote, type LocalView } from '@/application/sync/applyRemote';
import { gameToPayload, type IdMap } from '@/application/sync/payloads';
import type { ChangeRecord, SyncKind } from '@/data/sync/syncApiTypes';
import type { SharedGroupState } from '@/data/sync/syncState';
import { createGame, WinnerSide, type Game } from '@/domain/models/game';
import { createGameSheet, allGames, type GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';

const IDS = ['l1', 'l2', 'l3', 'l4'];
const toGroup: IdMap = new Map(IDS.map((l, i) => [l, `g${i + 1}`]));

function player(id: string, name: string): Player {
  return { id, playerName: name, firstName: null, lastName: null };
}

const PLAYERS: Player[] = IDS.map((id, i) => player(id, `Spieler ${i + 1}`));

function baseState(over: Partial<SharedGroupState> = {}): SharedGroupState {
  return {
    groupId: 'grp',
    groupKey: 'k',
    adminToken: null,
    lastSeq: 10,
    status: 'shared',
    versions: {},
    playerLinks: Object.fromEntries(
      IDS.map((l, i) => [`g${i + 1}`, { localPlayerId: l, groupName: `Spieler ${i + 1}` }]),
    ),
    gameOrder: {},
    pausedRecords: [],
    uploadComplete: true,
    pendingKey: null,
    serverCreated: true,
    ...over,
  };
}

function mkGame(): Game {
  return createGame({
    rePlayerIds: ['l1', 'l2'],
    contraPlayerIds: ['l3', 'l4'],
    winner: WinnerSide.re,
    flagCodes: [],
    playedAt: new Date('2026-12-01T18:00:00.000Z'),
  });
}

function sheetWith(games: Game[]): GameSheet {
  const s = createGameSheet({ players: PLAYERS, groupId: 'grp' });
  const rounds = [];
  for (let i = 0; i < games.length; i += 4) {
    rounds.push({ index: rounds.length, games: games.slice(i, i + 4) });
  }
  return { ...s, id: 'sh1', rounds };
}

let seq = 10;
function rec(
  kind: SyncKind,
  entityId: string,
  version: number,
  payload: unknown,
  extra: Partial<ChangeRecord> = {},
): ChangeRecord {
  seq += 1;
  return {
    seq,
    kind,
    entityId,
    sheetId: null,
    version,
    deleted: false,
    payload,
    deviceName: 'Tablet',
    at: '2026-12-02T10:00:00.000Z',
    ...extra,
  };
}

function gameRec(g: Game, version = 1, extra: Partial<ChangeRecord> = {}): ChangeRecord {
  return rec('game', g.id, version, gameToPayload(g, toGroup), { sheetId: 'sh1', ...extra });
}

function view(sheet: GameSheet | null, over: Partial<LocalView> = {}): LocalView {
  return {
    sheets: new Map(sheet === null ? [] : [[sheet.id, sheet]]),
    players: PLAYERS,
    pendingGames: new Map(),
    group: null,
    ...over,
  };
}

function ids(sheet: GameSheet): string[] {
  return [...allGames(sheet)].map((g) => g.id);
}

beforeEach(() => {
  seq = 10;
});

describe('applyRemote', () => {
  test('fremdes neues Spiel wird hinten angehaengt, eigene offene Spiele danach', () => {
    const g1 = mkGame();
    const remote = mkGame();
    const pending = mkGame();
    const sheet = sheetWith([g1]);
    const state = baseState({ gameOrder: { sh1: [g1.id] }, versions: { [`game:${g1.id}`]: 1 } });
    const r = applyRemote(
      state,
      [gameRec(remote)],
      view(sheet, { pendingGames: new Map([['sh1', [pending]]]) }),
    );
    expect(r.sheetsToSave).toHaveLength(1);
    expect(ids(r.sheetsToSave[0]!)).toEqual([g1.id, remote.id, pending.id]);
    expect(r.state.gameOrder['sh1']).toEqual([g1.id, remote.id]);
    expect(r.state.versions[`game:${remote.id}`]).toBe(1);
    expect(r.state.lastSeq).toBe(11);
    expect(r.question).toBeNull();
  });

  test('eigenes Echo aendert nichts', () => {
    const g1 = mkGame();
    const sheet = sheetWith([g1]);
    const state = baseState({ gameOrder: { sh1: [g1.id] }, versions: { [`game:${g1.id}`]: 2 } });
    const r = applyRemote(state, [gameRec(g1, 2)], view(sheet));
    expect(r.sheetsToSave).toEqual([]);
    expect(r.state.gameOrder).toEqual(state.gameOrder);
    expect(r.state.lastSeq).toBe(11);
  });

  test('bereits in gameOrder stehendes pending-Spiel wird nicht doppelt angehaengt', () => {
    const g1 = mkGame();
    const sheet = sheetWith([]);
    const r = applyRemote(
      baseState(),
      [gameRec(g1)],
      view(sheet, { pendingGames: new Map([['sh1', [g1]]]) }),
    );
    expect(ids(r.sheetsToSave[0]!)).toEqual([g1.id]);
  });

  test('Tombstone entfernt Spiel und Runden ruecken nach', () => {
    const gs = [mkGame(), mkGame(), mkGame(), mkGame(), mkGame()];
    const sheet = sheetWith(gs);
    const state = baseState({
      gameOrder: { sh1: gs.map((g) => g.id) },
      versions: Object.fromEntries(gs.map((g) => [`game:${g.id}`, 1])),
    });
    const r = applyRemote(
      state,
      [rec('game', gs[0]!.id, 2, null, { sheetId: 'sh1', deleted: true })],
      view(sheet),
    );
    const out = r.sheetsToSave[0]!;
    expect(out.rounds.map((x) => x.games.length)).toEqual([4]);
    expect(ids(out)).toEqual(gs.slice(1).map((g) => g.id));
    expect(r.state.gameOrder['sh1']).toEqual(gs.slice(1).map((g) => g.id));
    expect(r.state.versions[`game:${gs[0]!.id}`]).toBe(2);
  });

  test('Spiel zu unbekanntem Bogen wird uebersprungen', () => {
    const r = applyRemote(baseState(), [gameRec(mkGame())], view(null));
    expect(r.sheetsToSave).toEqual([]);
    expect(r.state.lastSeq).toBe(11);
    expect(r.state.gameOrder).toEqual({});
  });

  test('unbekannter Spieler ohne Namensgleichheit wird angelegt und verknuepft', () => {
    const r = applyRemote(baseState(), [rec('player', 'g9', 1, { playerName: 'Neuer' })], view(null));
    expect(r.playersToCreate).toHaveLength(1);
    const p = r.playersToCreate[0]!;
    expect(p.playerName).toBe('Neuer');
    expect(p.firstName).toBeNull();
    expect(p.lastName).toBeNull();
    expect(r.state.playerLinks['g9']).toEqual({ localPlayerId: p.id, groupName: 'Neuer' });
    expect(r.state.versions['player:g9']).toBe(1);
    expect(r.question).toBeNull();
  });

  test('unbekannter Spieler mit gleichnamigem lokalem -> question, Rest pausiert, lastSeq davor', () => {
    const before = rec('player', 'g8', 1, { playerName: 'Frei' });
    const q = rec('player', 'g9', 1, { playerName: '  spieler 1 ' });
    const after = rec('player', 'g7', 1, { playerName: 'Spaeter' });
    // g1 ist verknuepft -> fuer die Frage ein unverknuepfter lokaler Spieler
    const free = player('lx', 'Spieler X');
    const state = baseState({ playerLinks: {} });
    const rq = applyRemote(
      state,
      [before, { ...q, payload: { playerName: ' spieler x ' } }, after],
      view(null, { players: [...PLAYERS, free] }),
    );
    expect(rq.question).toEqual({
      kind: 'newGroupPlayer',
      groupPlayerId: 'g9',
      groupName: 'spieler x',
      sameNameLocalId: 'lx',
    });
    expect(rq.playersToCreate.map((p) => p.playerName)).toEqual(['Frei']);
    expect(rq.state.pausedRecords.map((x) => x.seq)).toEqual([q.seq, after.seq]);
    expect(rq.state.lastSeq).toBe(q.seq - 1);
    expect(rq.state.playerLinks['g9']).toBeUndefined();
    expect(rq.state.playerLinks['g7']).toBeUndefined();
  });

  test('pausierte Eintraege werden bei erneutem Aufruf wieder verarbeitet', () => {
    const q = rec('player', 'g9', 1, { playerName: 'Neu' });
    const state = baseState({ pausedRecords: [q], lastSeq: q.seq - 1 });
    const r = applyRemote(state, [], view(null));
    expect(r.playersToCreate.map((p) => p.playerName)).toEqual(['Neu']);
    expect(r.state.pausedRecords).toEqual([]);
    expect(r.state.lastSeq).toBe(q.seq);
  });

  test('Gruppen-Umbenennung eines Spielers aendert nur groupName', () => {
    const r = applyRemote(
      baseState(),
      [rec('player', 'g1', 3, { playerName: 'Anders' })],
      view(null),
    );
    expect(r.state.playerLinks['g1']).toEqual({ localPlayerId: 'l1', groupName: 'Anders' });
    expect(r.playersToCreate).toEqual([]);
    expect(r.notices.map((n) => n.kind)).toEqual(['playerRenamedInGroup']);
    expect(r.notices[0]!.text).toContain('Anders');
  });

  test('Zusammenfuehren in der Gruppe bei verschiedenen lokalen Spielern -> question mergedGroupPlayers', () => {
    const r = applyRemote(
      baseState(),
      [rec('player', 'g2', 4, { mergedInto: 'g1' }, { deleted: true })],
      view(null),
    );
    expect(r.question).toEqual({
      kind: 'mergedGroupPlayers',
      keptGroupId: 'g1',
      droppedGroupId: 'g2',
      localA: 'l1',
      localB: 'l2',
    });
    expect(r.state.pausedRecords).toHaveLength(1);
    expect(r.state.lastSeq).toBe(10);
  });

  test('Zusammenfuehren bei demselben lokalen Spieler verschiebt die Verknuepfung still', () => {
    const state = baseState({
      playerLinks: {
        g1: { localPlayerId: 'l1', groupName: 'A' },
        g2: { localPlayerId: 'l1', groupName: 'B' },
      },
    });
    const r = applyRemote(
      state,
      [rec('player', 'g2', 4, { mergedInto: 'g1' }, { deleted: true })],
      view(null),
    );
    expect(r.question).toBeNull();
    expect(r.state.playerLinks['g2']).toEqual({ localPlayerId: 'l1', groupName: 'B', aliasOf: 'g1' });
    expect(r.state.playerLinks['g1']).toEqual({ localPlayerId: 'l1', groupName: 'A' });
  });

  test('Bogen-Record legt Bogen neu an und Gruppen-Record uebernimmt den Namen', () => {
    const g1 = mkGame();
    const sheetPayload = {
      title: 'Abend',
      createdAt: '2026-12-01T17:00:00.000Z',
      playedAt: '2026-12-01T17:00:00.000Z',
      playerIds: ['g1', 'g2', 'g3', 'g4'],
      stackingModeOverride: null,
      specialPointsOverride: null,
      substitutions: [],
    };
    const group: SheetGroup = {
      id: 'grp',
      name: 'Alt',
      type: GroupType.season,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      dirty: false,
    };
    const r = applyRemote(
      baseState(),
      [
        rec('group', 'grp', 1, { name: 'Neu', type: 'season' }),
        rec('sheet', 'sh1', 1, sheetPayload, { sheetId: 'sh1' }),
        gameRec(g1),
      ],
      view(null, { group }),
    );
    expect(r.group?.name).toBe('Neu');
    expect(r.notices.map((n) => n.kind)).toEqual(['groupRenamed']);
    expect(r.sheetsToSave).toHaveLength(1);
    expect(r.sheetsToSave[0]!.groupId).toBe('grp');
    expect(ids(r.sheetsToSave[0]!)).toEqual([g1.id]);
  });

  test('Bogen-Tombstone loescht Bogen und gameOrder; Eingaben bleiben unveraendert', () => {
    const g1 = mkGame();
    const sheet = sheetWith([g1]);
    const state = baseState({ gameOrder: { sh1: [g1.id] } });
    const frozen = JSON.stringify(state);
    const r = applyRemote(
      state,
      [rec('sheet', 'sh1', 2, null, { sheetId: 'sh1', deleted: true })],
      view(sheet),
    );
    expect(r.sheetsToDelete).toEqual(['sh1']);
    expect(r.sheetsToSave).toEqual([]);
    expect(r.state.gameOrder['sh1']).toBeUndefined();
    expect(JSON.stringify(state)).toBe(frozen);
  });

  test('Spiel nach stillem Zusammenfuehren mit alter ID wird uebernommen', () => {
    const state = baseState({
      playerLinks: {
        g1: { localPlayerId: 'l1', groupName: 'A' },
        g2: { localPlayerId: 'l1', groupName: 'B' },
        g3: { localPlayerId: 'l3', groupName: 'C' },
        g4: { localPlayerId: 'l4', groupName: 'D' },
      },
    });
    const g = mkGame();
    const r = applyRemote(
      state,
      [rec('player', 'g2', 4, { mergedInto: 'g1' }, { deleted: true }), gameRec(g)],
      view(sheetWith([])),
    );
    expect(r.question).toBeNull();
    expect(r.notices).toEqual([]);
    expect(ids(r.sheetsToSave[0]!)).toEqual([g.id]);
  });

  test('unbekannter Spieler-Verweis legt Platzhalter an und uebernimmt das Spiel', () => {
    const g = mkGame();
    const state = baseState({
      playerLinks: { g1: { localPlayerId: 'l1', groupName: 'A' } },
    });
    const sheet = sheetWith([]);
    const r = applyRemote(state, [gameRec(g)], view(sheet));
    expect(ids(r.sheetsToSave[0]!)).toEqual([g.id]);
    expect(r.playersToCreate.map((p) => p.playerName).sort()).toEqual([
      'Unbekannt (g2)',
      'Unbekannt (g3)',
      'Unbekannt (g4)',
    ]);
    expect(r.notices.filter((n) => n.kind === 'unknownPlayerCreated')).toHaveLength(3);
    expect(r.state.playerLinks['g2']!.groupName).toBe('Unbekannt (g2)');
  });

  test('spaeter eintreffender Spieler-Record benennt den Platzhalter um', () => {
    const g = mkGame();
    const state = baseState({
      playerLinks: { g1: { localPlayerId: 'l1', groupName: 'A' } },
    });
    const first = applyRemote(state, [gameRec(g)], view(sheetWith([])));
    const ph = first.playersToCreate.find((p) => p.playerName === 'Unbekannt (g2)')!;
    const r = applyRemote(
      first.state,
      [rec('player', 'g2', 1, { playerName: 'Berta' })],
      view(null, { players: [...PLAYERS, ...first.playersToCreate] }),
    );
    expect(r.question).toBeNull();
    expect(r.playersToUpdate).toEqual([{ ...ph, playerName: 'Berta' }]);
    expect(r.state.playerLinks['g2']).toEqual({ localPlayerId: ph.id, groupName: 'Berta' });
  });

  test('Bogen-Record fuer Bogen einer anderen Gruppe wird mit Notice uebersprungen und nichts geaendert', () => {
    const foreign = { ...sheetWith([]), groupId: 'andere' };
    const g = mkGame();
    const r = applyRemote(
      baseState(),
      [
        rec('sheet', 'sh1', 2, null, { sheetId: 'sh1', deleted: true }),
        gameRec(g),
      ],
      view(foreign),
    );
    expect(r.sheetsToDelete).toEqual([]);
    expect(r.sheetsToSave).toEqual([]);
    expect(r.state.gameOrder).toEqual({});
    expect(r.notices.map((n) => n.kind)).toEqual(['recordSkipped', 'recordSkipped']);
    expect(r.state.lastSeq).toBe(12);
  });

  test('kaputter Gruppen-Payload blockiert nicht, Notice, lastSeq laeuft weiter', () => {
    const group: SheetGroup = {
      id: 'grp',
      name: 'Alt',
      type: GroupType.season,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      dirty: false,
    };
    const r = applyRemote(
      baseState(),
      [rec('group', 'grp', 1, { name: 5 }), rec('player', 'g9', 1, { playerName: 'Neu' })],
      view(null, { group }),
    );
    expect(r.notices.map((n) => n.kind)).toEqual(['recordSkipped']);
    expect(r.notices[0]!.text).toContain('group grp');
    expect(r.playersToCreate).toHaveLength(1);
    expect(r.state.lastSeq).toBe(12);
  });

  test('Entity-ID __proto__ wird uebersprungen', () => {
    const r = applyRemote(
      baseState(),
      [
        rec('player', '__proto__', 1, { playerName: 'X' }),
        rec('sheet', '__proto__', 1, null, { sheetId: '__proto__', deleted: true }),
      ],
      view(null),
    );
    expect(r.notices.map((n) => n.kind)).toEqual(['recordSkipped', 'recordSkipped']);
    expect(Object.hasOwn(r.state.playerLinks, '__proto__')).toBe(false);
    expect(r.playersToCreate).toEqual([]);
    expect(r.state.lastSeq).toBe(12);
  });

  test('Platzhalter wird nicht umbenannt, wenn der Name lokal schon vergeben ist (Notice)', () => {
    const g = mkGame();
    const state = baseState({
      playerLinks: { g1: { localPlayerId: 'l1', groupName: 'A' } },
    });
    const first = applyRemote(state, [gameRec(g)], view(sheetWith([])));
    const ph = first.playersToCreate.find((p) => p.playerName === 'Unbekannt (g2)')!;
    const berta = player('lb', 'Berta');
    const r = applyRemote(
      first.state,
      [rec('player', 'g2', 1, { playerName: ' berta ' })],
      view(null, { players: [...PLAYERS, berta, ...first.playersToCreate] }),
    );
    expect(r.question).toBeNull();
    expect(r.playersToUpdate).toEqual([]);
    expect(r.playersToCreate).toEqual([]);
    expect(r.state.playerLinks['g2']).toEqual({ localPlayerId: ph.id, groupName: 'berta' });
    const n = r.notices.find((x) => x.kind === 'placeholderNameTaken');
    expect(n?.text).toContain('berta');
  });

  test('Spiel-Record fuer unbekannten Bogen erzeugt recordSkipped-Notice', () => {
    const g = mkGame();
    const r = applyRemote(baseState(), [gameRec(g)], view(null));
    expect(r.notices.map((n) => n.kind)).toEqual(['recordSkipped']);
    expect(r.notices[0]!.text).toContain(g.id);
    expect(r.state.lastSeq).toBe(11);
    const r2 = applyRemote(baseState(), [gameRec(g, 1, { sheetId: null })], view(null));
    expect(r2.notices.map((n) => n.kind)).toEqual(['recordSkipped']);
  });

  test('gleichnamiger, schon verknuepfter lokaler Spieler -> Frage', () => {
    const r = applyRemote(
      baseState(),
      [rec('player', 'g9', 1, { playerName: ' SPIELER 1 ' })],
      view(null),
    );
    expect(r.question).toEqual({
      kind: 'newGroupPlayer',
      groupPlayerId: 'g9',
      groupName: 'SPIELER 1',
      sameNameLocalId: 'l1',
    });
    expect(r.playersToCreate).toEqual([]);
  });
});
