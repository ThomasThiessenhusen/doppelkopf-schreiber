import { createGame, WinnerSide } from '@/domain/models/game';
import {
  copyGameSheet,
  createGameSheet,
  removeGame,
  sheetWithGame,
  type GameSheet,
} from '@/domain/models/gameSheet';
import { ALL_FLAGS } from '@/domain/scoring/scoringRules';
import {
  enabledSpecialPoints,
  kindOfFlagCode,
  overrideFor,
  rawDisabledSpecialPoints,
  SPECIAL_POINT_KINDS,
  specialPointCodes,
  specialPointsFromJson,
  specialPointsToJson,
  usedSpecialPoints,
} from '@/domain/scoring/specialPoints';

function emptySheet(): GameSheet {
  return createGameSheet({
    players: ['a', 'b', 'c', 'd'].map((id) => ({
      id,
      playerName: id,
      firstName: null,
      lastName: null,
    })),
  });
}

function gameWith(flagCodes: string[]) {
  return createGame({
    rePlayerIds: ['a', 'b'],
    contraPlayerIds: ['c', 'd'],
    winner: WinnerSide.re,
    flagCodes,
  });
}

describe('specialPoints — Sorten und Codes', () => {
  test('Reihenfolge der Sorten ist verbindlich', () => {
    expect(SPECIAL_POINT_KINDS).toEqual([
      'inTheDark',
      'doppelkopf',
      'fuchsGefangen',
      'fuchsLetzterStich',
      'karlchen',
      'karlchenGefangen',
      'dulleGefangen',
    ]);
  });

  test('kindOfFlagCode ordnet Codes zu; Ansagen und Stufen gehoeren keiner Sorte', () => {
    expect(kindOfFlagCode('contraDulleGefangen')).toBe('dulleGefangen');
    expect(kindOfFlagCode('reFuchs2')).toBe('fuchsGefangen');
    expect(kindOfFlagCode('reAnnounced')).toBeNull();
    expect(kindOfFlagCode('under90')).toBeNull();
  });

  test.each(SPECIAL_POINT_KINDS.map((k) => [k]))(
    '%s: alle Codes existieren und werden zurueckgeordnet',
    (kind) => {
      const { re, contra } = specialPointCodes(kind);
      expect(re.length).toBeGreaterThan(0);
      expect(contra.length).toBe(re.length);
      for (const code of [...re, ...contra]) {
        expect(ALL_FLAGS.some((f) => f.code === code)).toBe(true);
        expect(kindOfFlagCode(code)).toBe(kind);
      }
    },
  );
});

describe('specialPoints — verwendet / erlaubt', () => {
  test('usedSpecialPoints findet Sorten in beliebiger Runde', () => {
    let sheet = emptySheet();
    for (let i = 0; i < 4; i++) sheet = sheetWithGame(sheet, gameWith([]));
    sheet = sheetWithGame(sheet, gameWith(['reKarlchen']));
    expect([...usedSpecialPoints(sheet)]).toEqual(['karlchen']);
  });

  test('Standard gilt ohne Override; Override [] schaltet alles an', () => {
    const sheet = emptySheet();
    expect(enabledSpecialPoints(sheet, ['karlchen']).has('karlchen')).toBe(false);
    expect(enabledSpecialPoints(sheet, ['karlchen']).has('doppelkopf')).toBe(true);
    const all = enabledSpecialPoints(copyGameSheet(sheet, { specialPointsOverride: [] }), [
      'karlchen',
    ]);
    expect([...all].sort()).toEqual([...SPECIAL_POINT_KINDS].sort());
  });

  test('verwendete Sorte bleibt trotz Deaktivierung an', () => {
    const sheet = sheetWithGame(emptySheet(), gameWith(['contraKarlchen']));
    expect(enabledSpecialPoints(sheet, ['karlchen']).has('karlchen')).toBe(true);
    const overridden = copyGameSheet(sheet, { specialPointsOverride: ['karlchen'] });
    expect(enabledSpecialPoints(overridden, []).has('karlchen')).toBe(true);
  });

  test('wird das einzige Spiel mit der Sorte geloescht, ist sie wieder abschaltbar', () => {
    const game = gameWith(['reKarlchen']);
    const sheet = sheetWithGame(emptySheet(), game);
    const without = removeGame(sheet, game.id);
    expect(enabledSpecialPoints(without, ['karlchen']).has('karlchen')).toBe(false);
  });
});

describe('specialPoints — Bogen-Dialog ohne Aenderung', () => {
  test('rawDisabledSpecialPoints: Override vor Standard', () => {
    const sheet = emptySheet();
    expect(rawDisabledSpecialPoints(sheet, ['karlchen'])).toEqual(['karlchen']);
    const own = copyGameSheet(sheet, { specialPointsOverride: ['dulleGefangen'] });
    expect(rawDisabledSpecialPoints(own, ['karlchen'])).toEqual(['dulleGefangen']);
  });

  test('Anwenden ohne Aenderung bleibt null, auch wenn eine Sorte verwendet wird', () => {
    const sheet = sheetWithGame(emptySheet(), gameWith(['reKarlchen']));
    const start = rawDisabledSpecialPoints(sheet, ['karlchen']);
    expect(overrideFor(start, ['karlchen'])).toBeNull();
  });
});

describe('specialPoints — JSON und overrideFor', () => {
  test('specialPointsFromJson ignoriert Unbekanntes und Duplikate', () => {
    expect(specialPointsFromJson(['karlchen', 'x', 'karlchen', 5])).toEqual(['karlchen']);
    expect(specialPointsFromJson('a')).toEqual([]);
    expect(specialPointsFromJson(undefined)).toEqual([]);
  });

  test('Roundtrip bringt Sorten in die verbindliche Reihenfolge', () => {
    expect(specialPointsFromJson(specialPointsToJson(['dulleGefangen', 'inTheDark']))).toEqual([
      'inTheDark',
      'dulleGefangen',
    ]);
  });

  test('overrideFor: gleiche Mengen -> null, sonst die Auswahl', () => {
    expect(overrideFor(['karlchen', 'inTheDark'], ['inTheDark', 'karlchen'])).toBeNull();
    expect(overrideFor([], [])).toBeNull();
    expect(overrideFor(['karlchen'], [])).toEqual(['karlchen']);
  });
});
