import { diffSheet } from '@/application/sync/captureChanges';
import { copyGame, createGame, WinnerSide, type Game } from '@/domain/models/game';
import {
  copyGameSheet,
  createGameSheet,
  removeGame,
  replaceGame,
  sheetWithGame,
  type GameSheet,
} from '@/domain/models/gameSheet';
import type { Player } from '@/domain/models/player';

const PLAYERS = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id }) as unknown as Player);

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

function emptySheet(): GameSheet {
  return createGameSheet({ players: PLAYERS, title: 'Abend' });
}

describe('diffSheet', () => {
  test('neues Spiel -> genau ein gameAdd', () => {
    const before = emptySheet();
    const g = game();
    const after = sheetWithGame(before, g);
    expect(diffSheet(before, after)).toEqual([{ kind: 'gameAdd', sheetId: before.id, game: g }]);
  });

  test('geaenderte Notiz -> gameUpdate', () => {
    const g = game();
    const before = sheetWithGame(emptySheet(), g);
    const updated = copyGame(g, { note: 'neu' });
    const after = replaceGame(before, updated);
    expect(diffSheet(before, after)).toEqual([
      { kind: 'gameUpdate', sheetId: before.id, game: updated },
    ]);
  });

  test('geloeschtes Spiel -> gameDelete', () => {
    const g = game();
    const before = sheetWithGame(emptySheet(), g);
    const after = removeGame(before, g.id);
    expect(diffSheet(before, after)).toEqual([
      { kind: 'gameDelete', sheetId: before.id, gameId: g.id },
    ]);
  });

  test('nur updatedAt/dirty geaendert -> keine Ops', () => {
    const before = sheetWithGame(emptySheet(), game());
    const after = copyGameSheet(before, {
      updatedAt: new Date('2030-01-01T00:00:00.000Z'),
      dirty: !before.dirty,
    });
    expect(diffSheet(before, after)).toEqual([]);
  });

  test('gleiche Spiele mit neuen Date-Objekten -> keine Ops', () => {
    const g = game('x');
    const before = sheetWithGame(emptySheet(), g);
    const clone = { ...g, playedAt: new Date(g.playedAt.getTime()) };
    expect(diffSheet(before, replaceGame(before, clone))).toEqual([]);
  });

  test('Titel geaendert -> sheetUpsert', () => {
    const before = sheetWithGame(emptySheet(), game());
    const after = copyGameSheet(before, { title: 'Anderer Titel' });
    expect(diffSheet(before, after)).toEqual([{ kind: 'sheetUpsert', sheet: after }]);
  });

  test('Bogen neu mit 3 Spielen -> sheetUpsert + 3 gameAdd in Reihenfolge', () => {
    const [a, b, c] = [game('a'), game('b'), game('c')] as [Game, Game, Game];
    const after = sheetWithGame(sheetWithGame(sheetWithGame(emptySheet(), a), b), c);
    expect(diffSheet(null, after)).toEqual([
      { kind: 'sheetUpsert', sheet: after },
      { kind: 'gameAdd', sheetId: after.id, game: a },
      { kind: 'gameAdd', sheetId: after.id, game: b },
      { kind: 'gameAdd', sheetId: after.id, game: c },
    ]);
  });

  test('Bogen geloescht -> sheetDelete', () => {
    const before = sheetWithGame(emptySheet(), game());
    expect(diffSheet(before, null)).toEqual([{ kind: 'sheetDelete', sheetId: before.id }]);
  });

  test('beide null -> keine Ops', () => {
    expect(diffSheet(null, null)).toEqual([]);
  });
});
