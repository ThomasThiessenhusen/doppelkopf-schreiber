import { createGame, gameFromJson, gameToJson, WinnerSide } from '@/domain/models/game';
import {
  copyGameSheet,
  createGameSheet,
  gameSheetFromJson,
  gameSheetToJson,
  gamesPerRound,
  nextSittingOutPlayerId,
  playerCount,
  referencedPlayerIds,
  removeGame,
  replaceGame,
  sheetWithGame,
  totalGames,
} from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';

const players5: readonly Player[] = [
  { id: 'a', playerName: 'Anna', firstName: null, lastName: null },
  { id: 'b', playerName: 'Ben', firstName: null, lastName: null },
  { id: 'c', playerName: 'Carla', firstName: null, lastName: null },
  { id: 'd', playerName: 'Dirk', firstName: null, lastName: null },
  { id: 'e', playerName: 'Eva', firstName: null, lastName: null },
];

const players4: readonly Player[] = players5.slice(0, 4);

describe('GameSheet', () => {
  test('createGameSheet stores only ids', () => {
    const sheet = createGameSheet({ players: players5 });
    expect(sheet.playerIds).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(playerCount(sheet)).toBe(5);
    expect(gamesPerRound(sheet)).toBe(5);
  });

  test('5 Spieler: Aussetzer-ID rotiert der Reihe nach', () => {
    let sheet = createGameSheet({ players: players5 });
    const out: string[] = [];
    for (let i = 0; i < 10; i++) {
      const id = nextSittingOutPlayerId(sheet);
      if (id === null) throw new Error('Erwartet Aussetzer bei 5 Spielern');
      out.push(id);
      sheet = sheetWithGame(
        sheet,
        createGame({
          rePlayerIds: sheet.playerIds.filter((p) => p !== id).slice(0, 2),
          contraPlayerIds: sheet.playerIds.filter((p) => p !== id).slice(2),
          sittingOutPlayerId: id,
          winner: WinnerSide.re,
          flagCodes: [],
        }),
      );
    }
    expect(out).toEqual(['a', 'b', 'c', 'd', 'e', 'a', 'b', 'c', 'd', 'e']);
  });

  test('4 Spieler: kein Aussetzer', () => {
    const sheet = createGameSheet({ players: players4 });
    expect(nextSittingOutPlayerId(sheet)).toBeNull();
    expect(gamesPerRound(sheet)).toBe(4);
  });

  test('totalGames zaehlt ueber Runden', () => {
    let sheet = createGameSheet({ players: players4 });
    sheet = sheetWithGame(
      sheet,
      createGame({
        rePlayerIds: ['a', 'b'],
        contraPlayerIds: ['c', 'd'],
        winner: WinnerSide.re,
        flagCodes: [],
      }),
    );
    expect(totalGames(sheet)).toBe(1);
  });

  test('Runden werden automatisch angelegt nach gamesPerRound Spielen', () => {
    let sheet = createGameSheet({ players: players4 });
    for (let i = 0; i < 5; i++) {
      sheet = sheetWithGame(
        sheet,
        createGame({
          rePlayerIds: ['a', 'b'],
          contraPlayerIds: ['c', 'd'],
          winner: WinnerSide.re,
          flagCodes: [],
        }),
      );
    }
    expect(sheet.rounds.length).toBe(2);
    expect(sheet.rounds[0]!.games.length).toBe(4);
    expect(sheet.rounds[1]!.games.length).toBe(1);
  });

  test('replaceGame ersetzt anhand der id', () => {
    let sheet = createGameSheet({ players: players4 });
    const g = createGame({
      rePlayerIds: ['a', 'b'],
      contraPlayerIds: ['c', 'd'],
      winner: WinnerSide.re,
      flagCodes: [],
    });
    sheet = sheetWithGame(sheet, g);
    const updated = { ...g, winner: WinnerSide.contra };
    sheet = replaceGame(sheet, updated);
    expect([...sheet.rounds[0]!.games][0]!.winner).toBe(WinnerSide.contra);
  });

  test('removeGame nummeriert Runden neu', () => {
    let sheet = createGameSheet({ players: players4 });
    const games: ReturnType<typeof createGame>[] = [];
    for (let i = 0; i < 5; i++) {
      const g = createGame({
        rePlayerIds: ['a', 'b'],
        contraPlayerIds: ['c', 'd'],
        winner: WinnerSide.re,
        flagCodes: [],
      });
      games.push(g);
      sheet = sheetWithGame(sheet, g);
    }
    sheet = removeGame(sheet, games[0]!.id);
    sheet = removeGame(sheet, games[1]!.id);
    sheet = removeGame(sheet, games[2]!.id);
    sheet = removeGame(sheet, games[3]!.id);
    expect(sheet.rounds.length).toBe(1);
    expect(sheet.rounds[0]!.index).toBe(0);
    expect(sheet.rounds[0]!.games.length).toBe(1);
    expect(totalGames(sheet)).toBe(1);
  });

  test('copyGameSheet stackingModeOverride: clear vs keep vs set', () => {
    let sheet = createGameSheet({ players: players4 });
    sheet = copyGameSheet(sheet, { stackingModeOverride: BockStackingMode.doppelbock });
    expect(sheet.stackingModeOverride).toBe(BockStackingMode.doppelbock);
    sheet = copyGameSheet(sheet, {});
    expect(sheet.stackingModeOverride).toBe(BockStackingMode.doppelbock);
    sheet = copyGameSheet(sheet, { stackingModeOverride: null });
    expect(sheet.stackingModeOverride).toBe(null);
  });

  test('Game.triggersManualBock wird in toJson/fromJson durchgereicht', () => {
    const game = createGame({
      rePlayerIds: ['a', 'b'],
      contraPlayerIds: ['c', 'd'],
      winner: WinnerSide.re,
      flagCodes: [],
      triggersManualBock: true,
    });
    const restored = gameFromJson(gameToJson(game));
    expect(restored.triggersManualBock).toBe(true);
  });

  test('Game.triggersManualBock default ist false (alte JSON ohne Feld)', () => {
    const raw: Record<string, unknown> = {
      id: 'g1',
      playedAt: new Date().toISOString(),
      rePlayerIds: ['a', 'b'],
      contraPlayerIds: ['c', 'd'],
      sittingOutPlayerId: null,
      winner: 're',
      flagCodes: [],
      note: null,
      isSolo: false,
    };
    const game = gameFromJson(raw);
    expect(game.triggersManualBock).toBe(false);
  });
});

describe('gameSheet JSON', () => {
  test('JSON-Roundtrip erhaelt alle Daten (mit Spielen, ohne players-Array)', () => {
    let sheet = createGameSheet({ players: players5, title: 'Stammtisch' });
    sheet = sheetWithGame(
      sheet,
      createGame({
        rePlayerIds: ['a', 'b'],
        contraPlayerIds: ['c', 'd'],
        sittingOutPlayerId: 'e',
        winner: WinnerSide.contra,
        flagCodes: ['under90', 'contraAnnounced'],
      }),
    );
    sheet = sheetWithGame(
      sheet,
      createGame({
        rePlayerIds: ['b'],
        contraPlayerIds: ['c', 'd', 'e'],
        sittingOutPlayerId: 'a',
        winner: WinnerSide.re,
        flagCodes: [],
        isSolo: true,
      }),
    );

    const json = gameSheetToJson(sheet);
    expect(json['playerIds']).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(json['players']).toBeUndefined();

    const restored = gameSheetFromJson(json);
    expect(restored.id).toBe(sheet.id);
    expect(restored.title).toBe('Stammtisch');
    expect(restored.playerIds).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(restored.rounds[0]!.games[0]!.flagCodes).toEqual(['under90', 'contraAnnounced']);
    expect(restored.rounds[0]!.games[0]!.winner).toBe(WinnerSide.contra);
    expect(restored.rounds[0]!.games[0]!.isSolo).toBe(false);
    expect(restored.rounds[0]!.games[1]!.isSolo).toBe(true);
    expect(restored.rounds[0]!.games[1]!.rePlayerIds).toEqual(['b']);
  });

  test('Fallback: liest legacy `players`-Snapshots und extrahiert IDs', () => {
    const legacy: Record<string, unknown> = {
      id: 'sheet-legacy',
      title: null,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      players: [
        { id: 'a', playerName: 'Anna', firstName: null, lastName: null },
        { id: 'b', playerName: 'Ben', firstName: null, lastName: null },
        { id: 'c', playerName: 'Carla', firstName: null, lastName: null },
        { id: 'd', playerName: 'Dirk', firstName: null, lastName: null },
      ],
      rounds: [],
      dirty: false,
      stackingModeOverride: null,
      specialPointsOverride: null,
      groupId: null,
    };
    const sheet = gameSheetFromJson(legacy);
    expect(sheet.playerIds).toEqual(['a', 'b', 'c', 'd']);
  });

  test('Fehler: weder playerIds noch players vorhanden', () => {
    const broken: Record<string, unknown> = {
      id: 's',
      title: null,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      rounds: [],
    };
    expect(() => gameSheetFromJson(broken)).toThrow(/playerIds/);
  });

  test('stackingModeOverride wird im JSON durchgereicht', () => {
    const sheet = copyGameSheet(createGameSheet({ players: players4 }), {
      stackingModeOverride: BockStackingMode.doppelbock,
    });
    const restored = gameSheetFromJson(gameSheetToJson(sheet));
    expect(restored.stackingModeOverride).toBe(BockStackingMode.doppelbock);
  });

  test('stackingModeOverride default ist null nach JSON-Roundtrip', () => {
    const sheet = createGameSheet({ players: players4 });
    const restored = gameSheetFromJson(gameSheetToJson(sheet));
    expect(restored.stackingModeOverride).toBeNull();
  });

  test('copyGameSheet specialPointsOverride: setzen, behalten, loeschen', () => {
    let sheet = createGameSheet({ players: players4 });
    expect(sheet.specialPointsOverride).toBeNull();
    sheet = copyGameSheet(sheet, { specialPointsOverride: ['karlchen'] });
    expect(sheet.specialPointsOverride).toEqual(['karlchen']);
    sheet = copyGameSheet(sheet, { title: 'x' });
    expect(sheet.specialPointsOverride).toEqual(['karlchen']);
    sheet = copyGameSheet(sheet, { specialPointsOverride: null });
    expect(sheet.specialPointsOverride).toBeNull();
  });

  test('specialPointsOverride JSON-Roundtrip; fehlendes Feld ist null, [] bleibt []', () => {
    const sheet = copyGameSheet(createGameSheet({ players: players4 }), {
      specialPointsOverride: ['dulleGefangen', 'karlchen'],
    });
    expect(gameSheetFromJson(gameSheetToJson(sheet)).specialPointsOverride).toEqual([
      'karlchen',
      'dulleGefangen',
    ]);
    const json = gameSheetToJson(createGameSheet({ players: players4 }));
    delete json['specialPointsOverride'];
    expect(gameSheetFromJson(json).specialPointsOverride).toBeNull();
    const empty = copyGameSheet(createGameSheet({ players: players4 }), {
      specialPointsOverride: [],
    });
    expect(gameSheetFromJson(gameSheetToJson(empty)).specialPointsOverride).toEqual([]);
  });

  test('groupId JSON-Roundtrip', () => {
    const original = copyGameSheet(createGameSheet({ players: players4 }), {
      groupId: 'group-42',
    });
    const restored = gameSheetFromJson(gameSheetToJson(original));
    expect(restored.groupId).toBe('group-42');
  });

  test('JSON ohne groupId-Feld liest als null (legacy)', () => {
    const json: Record<string, unknown> = {
      id: 'sheet-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      playerIds: ['a', 'b', 'c', 'd'],
      rounds: [],
      dirty: false,
    };
    const sheet = gameSheetFromJson(json);
    expect(sheet.groupId).toBeNull();
  });

  test('Fehler: playerIds-Laenge nicht 4 oder 5', () => {
    const bad: Record<string, unknown> = {
      id: 's',
      title: null,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      playerIds: ['a', 'b', 'c'],
      rounds: [],
    };
    expect(() => gameSheetFromJson(bad)).toThrow(/4 oder 5/);
  });

  test('Fehler: playerIds enthaelt nur Garbage (gefiltert zu leerer Liste)', () => {
    const garbage: Record<string, unknown> = {
      id: 's',
      title: null,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      playerIds: [1, 2, 3, 4],
      rounds: [],
    };
    expect(() => gameSheetFromJson(garbage)).toThrow(/4 oder 5/);
  });
});

describe('gameSheet playedAt', () => {
  test('createGameSheet belegt playedAt mit dem Erstellzeitpunkt vor', () => {
    const at = new Date('2026-06-01T18:30:00.000Z');
    const s = createGameSheet({ players: players4, at });
    expect(s.playedAt).toEqual(at);
    expect(s.createdAt).toEqual(at);
  });

  test('copyGameSheet aendert playedAt, createdAt bleibt', () => {
    const s = createGameSheet({ players: players4, at: new Date('2026-06-01T18:30:00.000Z') });
    const played = new Date('2026-05-20T19:00:00.000Z');
    const next = copyGameSheet(s, { playedAt: played });
    expect(next.playedAt).toEqual(played);
    expect(next.createdAt).toEqual(s.createdAt);
  });

  test('copyGameSheet ohne playedAt-Patch behaelt den Wert', () => {
    const s = createGameSheet({ players: players4 });
    expect(copyGameSheet(s, { title: 'x' }).playedAt).toEqual(s.playedAt);
  });

  test('JSON-Roundtrip erhaelt playedAt', () => {
    const played = new Date('2026-05-20T19:00:00.000Z');
    const s = copyGameSheet(createGameSheet({ players: players4 }), { playedAt: played });
    expect(gameSheetFromJson(gameSheetToJson(s)).playedAt).toEqual(played);
  });

  test('JSON ohne playedAt faellt auf createdAt zurueck (legacy)', () => {
    const sheet = gameSheetFromJson({
      id: 's',
      createdAt: '2026-01-01T10:00:00.000Z',
      updatedAt: '2026-01-02T10:00:00.000Z',
      playerIds: ['a', 'b', 'c', 'd'],
      rounds: [],
      dirty: false,
    });
    expect(sheet.playedAt).toEqual(new Date('2026-01-01T10:00:00.000Z'));
  });
});

describe('gameSheet substitutions', () => {
  const sub = { substituteId: 'a', mainPlayerId: 'x' };

  test('createGameSheet startet ohne Vertretungen', () => {
    expect(createGameSheet({ players: players4 }).substitutions).toEqual([]);
  });

  test('JSON-Roundtrip erhaelt Vertretungen', () => {
    const s = copyGameSheet(createGameSheet({ players: players4 }), { substitutions: [sub] });
    expect(gameSheetFromJson(gameSheetToJson(s)).substitutions).toEqual([sub]);
  });

  test('JSON ohne substitutions-Key -> leere Liste', () => {
    const json = gameSheetToJson(createGameSheet({ players: players4 }));
    delete json['substitutions'];
    expect(gameSheetFromJson(json).substitutions).toEqual([]);
  });

  test('kaputte Eintraege werden beim Laden verworfen', () => {
    const json = gameSheetToJson(createGameSheet({ players: players4 }));
    json['substitutions'] = [null, { substituteId: 1 }, sub];
    expect(gameSheetFromJson(json).substitutions).toEqual([sub]);
  });

  test('copyGameSheet setzt und behaelt Vertretungen', () => {
    const s = copyGameSheet(createGameSheet({ players: players4 }), { substitutions: [sub] });
    expect(s.substitutions).toEqual([sub]);
    expect(copyGameSheet(s, { title: 'x' }).substitutions).toEqual([sub]);
  });

  test('referencedPlayerIds enthaelt Bogen-Spieler und Stammspieler', () => {
    const s = copyGameSheet(createGameSheet({ players: players4 }), { substitutions: [sub] });
    expect([...referencedPlayerIds(s)].sort()).toEqual(['a', 'b', 'c', 'd', 'x']);
  });
});
