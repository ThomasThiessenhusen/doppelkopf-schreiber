import {
  applyGroupPayload,
  gameFromPayload,
  gameToPayload,
  groupToPayload,
  PayloadTooLargeError,
  playerToPayload,
  rebuildRounds,
  sheetFromPayload,
  sheetToPayload,
  UnknownPlayerError,
  type IdMap,
} from '@/application/sync/payloads';
import { createGame, createPointsGame, WinnerSide, type Game } from '@/domain/models/game';
import { createGameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';

const LOCAL = ['l1', 'l2', 'l3', 'l4', 'l5'];
const toGroup: IdMap = new Map(LOCAL.map((l, i) => [l, `g${i + 1}`]));
const toLocal: IdMap = new Map(LOCAL.map((l, i) => [`g${i + 1}`, l]));

function players(n: number): Player[] {
  return LOCAL.slice(0, n).map((id) => ({ id }) as unknown as Player);
}

function game(): Game {
  return createGame({
    rePlayerIds: ['l1', 'l2'],
    contraPlayerIds: ['l3', 'l4'],
    sittingOutPlayerId: 'l5',
    winner: WinnerSide.contra,
    flagCodes: ['fuchs'],
    note: 'Notiz',
    triggersManualBock: true,
    playedAt: new Date('2026-12-01T18:00:00.000Z'),
  });
}

function games(n: number): Game[] {
  return Array.from({ length: n }, () => game());
}

describe('payloads', () => {
  test('Spiel-Rundreise mit Uebersetzung erhaelt alle Felder inkl. pointsByPlayerId', () => {
    const g = game();
    const payload = gameToPayload(g, toGroup);
    expect(payload['rePlayerIds']).toEqual(['g1', 'g2']);
    expect(payload['sittingOutPlayerId']).toBe('g5');
    expect(gameFromPayload(g.id, payload, toLocal)).toEqual(g);

    const pg = createPointsGame({
      pointsByPlayerId: { l1: 5, l2: -5 },
      sittingOutPlayerId: 'l3',
      playedAt: new Date('2026-12-02T10:00:00.000Z'),
    });
    const pp = gameToPayload(pg, toGroup);
    expect(pp['pointsByPlayerId']).toEqual({ g1: 5, g2: -5 });
    expect(gameFromPayload(pg.id, pp, toLocal)).toEqual(pg);
  });

  test('leeres pointsByPlayerId bleibt Objekt, fehlendes bleibt undefined', () => {
    const base = game();
    const empty: Game = { ...base, pointsByPlayerId: {} };
    const back = gameFromPayload(empty.id, gameToPayload(empty, toGroup), toLocal);
    expect(back.pointsByPlayerId).toEqual({});
    const none = gameFromPayload(base.id, gameToPayload(base, toGroup), toLocal);
    expect(none.pointsByPlayerId).toBeUndefined();
  });

  test('rebuildRounds 9 Spiele bei 4 Spielern -> Runden 4,4,1', () => {
    const rounds = rebuildRounds(games(9), 4);
    expect(rounds.map((r) => r.games.length)).toEqual([4, 4, 1]);
    expect(rounds.map((r) => r.index)).toEqual([0, 1, 2]);
  });

  test('rebuildRounds 10 Spiele bei 5 Spielern -> 5,5', () => {
    expect(rebuildRounds(games(10), 5).map((r) => r.games.length)).toEqual([5, 5]);
  });

  test('Bogen-Rundreise uebersetzt playerIds und Vertretungen', () => {
    const base = createGameSheet({
      players: players(4),
      title: 'Abend',
      at: new Date('2026-12-01T17:00:00.000Z'),
      groupId: 'grp',
    });
    const sheet = {
      ...base,
      substitutions: [{ substituteId: 'l4', mainPlayerId: 'l5' }],
      stackingModeOverride: 'doppelbock' as const,
      specialPointsOverride: [] as const,
    };
    const payload = sheetToPayload(sheet, toGroup);
    expect(payload['playerIds']).toEqual(['g1', 'g2', 'g3', 'g4']);
    expect(payload['substitutions']).toEqual([{ substituteId: 'g4', mainPlayerId: 'g5' }]);
    const gs = games(5);
    const back = sheetFromPayload(sheet.id, 'grp', payload, toLocal, gs);
    expect(back.playerIds).toEqual(sheet.playerIds);
    expect(back.substitutions).toEqual(sheet.substitutions);
    expect(back.title).toBe('Abend');
    expect(back.groupId).toBe('grp');
    expect(back.playedAt).toEqual(sheet.playedAt);
    expect(back.stackingModeOverride).toBe('doppelbock');
    expect(back.specialPointsOverride).toEqual([]);
    expect(back.rounds.map((r) => r.games.length)).toEqual([4, 1]);
  });

  test('unbekannte Gruppen-Spieler-ID -> UnknownPlayerError mit ID', () => {
    const payload = gameToPayload(game(), toGroup);
    const partial: IdMap = new Map([['g1', 'l1']]);
    try {
      gameFromPayload('x', payload, partial);
      throw new Error('erwartet: UnknownPlayerError');
    } catch (e) {
      expect(e).toBeInstanceOf(UnknownPlayerError);
      expect((e as UnknownPlayerError).groupPlayerId).toBe('g2');
    }
    expect(() => gameToPayload(game(), new Map())).toThrow(UnknownPlayerError);
  });

  test('normales Spiel mit 4 Spielern ist < 16384 Bytes und wirft nicht', () => {
    const g = createGame({
      rePlayerIds: ['l1', 'l2'],
      contraPlayerIds: ['l3', 'l4'],
      winner: WinnerSide.re,
      flagCodes: ['a', 'b', 'c'],
      note: 'x'.repeat(500),
    });
    const payload = gameToPayload(g, toGroup);
    expect(new TextEncoder().encode(JSON.stringify(payload)).length).toBeLessThan(16384);
  });

  test('Spiel mit sehr langer Notiz (17000 Zeichen) -> PayloadTooLargeError', () => {
    const g = { ...game(), note: 'x'.repeat(17000) };
    expect(() => gameToPayload(g, toGroup)).toThrow(PayloadTooLargeError);
  });

  test('Umlaute zaehlen als UTF-8-Bytes (8200 x ae -> PayloadTooLargeError)', () => {
    const g = { ...game(), note: '\u00e4'.repeat(8200) };
    expect(() => gameToPayload(g, toGroup)).toThrow(PayloadTooLargeError);
  });

  test('Bogen mit sehr langem Titel -> PayloadTooLargeError', () => {
    const s = { ...createGameSheet({ players: players(4) }), title: 'x'.repeat(17000) };
    expect(() => sheetToPayload(s, toGroup)).toThrow(PayloadTooLargeError);
  });

  test('Gruppen- und Spieler-Payload', () => {
    const g: SheetGroup = {
      id: 'grp',
      name: 'Alt',
      type: GroupType.season,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      dirty: true,
    };
    expect(groupToPayload(g)).toEqual({ name: 'Alt', type: 'season', series: null });
    const applied = applyGroupPayload(g, { name: 'Neu', type: 'tournament' });
    expect(applied.name).toBe('Neu');
    expect(applied.type).toBe('tournament');
    expect(applied.dirty).toBe(false);
    expect(applied.series).toBeUndefined();
    expect(playerToPayload('Anna')).toEqual({ playerName: 'Anna' });
  });

  test('Gruppen-Payload mit Serie: setzen, entfernen, fehlend (alte App) behaelt sie', () => {
    const g: SheetGroup = {
      id: 'grp',
      name: 'Saison 2026',
      type: GroupType.season,
      series: { id: 's1', name: 'Donnerstag' },
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      dirty: true,
    };
    expect(groupToPayload(g)).toEqual({
      name: 'Saison 2026',
      type: 'season',
      series: { id: 's1', name: 'Donnerstag' },
    });
    // Andere Serie vom Server
    const moved = applyGroupPayload(g, { name: 'Saison 2026', type: 'season', series: { id: 's2', name: 'Freitag' } });
    expect(moved.series).toEqual({ id: 's2', name: 'Freitag' });
    // Ausdruecklich entfernt
    expect(applyGroupPayload(g, { name: 'Saison 2026', type: 'season', series: null }).series).toBeUndefined();
    // Feld fehlt (aeltere App hat umbenannt): Zuordnung bleibt
    const renamedByOldApp = applyGroupPayload(g, { name: 'Saison 26', type: 'season' });
    expect(renamedByOldApp.name).toBe('Saison 26');
    expect(renamedByOldApp.series).toEqual({ id: 's1', name: 'Donnerstag' });
  });
});
