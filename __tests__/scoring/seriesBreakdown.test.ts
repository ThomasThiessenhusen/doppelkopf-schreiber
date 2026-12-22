import { createGame, WinnerSide, type Game } from '@/domain/models/game';
import type { GameSheet } from '@/domain/models/gameSheet';
import { GroupType } from '@/domain/models/groupType';
import type { Player } from '@/domain/models/player';
import { createPlayerLookup } from '@/domain/models/playerLookup';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import type { Substitution } from '@/domain/models/substitution';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { calculateSeriesBreakdown, type SeriesRow } from '@/domain/scoring/seriesBreakdown';

const p = (id: string, name: string): Player => ({
  id,
  playerName: name,
  firstName: null,
  lastName: null,
});
const alice = p('a', 'Alice');
const bob = p('b', 'Bob');
const carol = p('c', 'Carol');
const dave = p('d', 'Dave');
const erik = p('e', 'Erik');
const lookup = createPlayerLookup([alice, bob, carol, dave, erik]);

const SERIES = { id: 's1', name: 'Donnerstag' };

function grp(id: string, createdAt: string): SheetGroup {
  return {
    id,
    name: id,
    type: GroupType.season,
    series: SERIES,
    createdAt: new Date(createdAt),
    updatedAt: new Date(createdAt),
    dirty: false,
  };
}

function sheet(opts: {
  id: string;
  groupId: string;
  playedAt: string;
  players: readonly Player[];
  games: readonly Game[];
  substitutions?: readonly Substitution[];
}): GameSheet {
  const at = new Date(opts.playedAt);
  return {
    id: opts.id,
    title: null,
    createdAt: at,
    playedAt: at,
    updatedAt: at,
    playerIds: opts.players.map((x) => x.id),
    rounds: opts.games.length === 0 ? [] : [{ index: 0, games: opts.games }],
    dirty: false,
    stackingModeOverride: null,
    specialPointsOverride: null,
    groupId: opts.groupId,
    substitutions: opts.substitutions ?? [],
  };
}

const reWin = (re: string[], contra: string[]): Game =>
  createGame({ rePlayerIds: re, contraPlayerIds: contra, winner: WinnerSide.re, flagCodes: [] });

const soloWin = (soloist: string, contra: string[]): Game =>
  createGame({
    rePlayerIds: [soloist],
    contraPlayerIds: contra,
    winner: WinnerSide.re,
    flagCodes: [],
    isSolo: true,
  });

function row(rows: readonly SeriesRow[], id: string): SeriesRow {
  const r = rows.find((x) => x.playerId === id);
  if (r === undefined) throw new Error(`keine Zeile fuer ${id}`);
  return r;
}

describe('calculateSeriesBreakdown', () => {
  // Saison 2025 (aelter, aber zuletzt angelegt): a, b, c, d — a+b gewinnen.
  // Saison 2026: a, b, c, e — c+e gewinnen. d spielt 2026 nicht, e spielt 2025 nicht.
  const g2025 = grp('Saison 2025', '2026-03-01T00:00:00.000Z');
  const g2026 = grp('Saison 2026', '2026-01-01T00:00:00.000Z');
  const sheets = [
    sheet({
      id: 'x1',
      groupId: g2026.id,
      playedAt: '2026-02-01T00:00:00.000Z',
      players: [alice, bob, carol, erik],
      games: [reWin(['c', 'e'], ['a', 'b'])],
    }),
    sheet({
      id: 'x0',
      groupId: g2025.id,
      playedAt: '2025-02-01T00:00:00.000Z',
      players: [alice, bob, carol, dave],
      games: [reWin(['a', 'b'], ['c', 'd'])],
    }),
    // Bogen ohne Gruppe und Bogen einer fremden Gruppe zaehlen nicht.
    sheet({
      id: 'fremd',
      groupId: 'andere',
      playedAt: '2024-01-01T00:00:00.000Z',
      players: [alice, bob, carol, dave],
      games: [reWin(['d', 'c'], ['a', 'b'])],
    }),
  ];

  const result = calculateSeriesBreakdown({
    groups: [g2026, g2025],
    sheets,
    defaultMode: BockStackingMode.sequential,
    lookup,
  });

  test('Spalten chronologisch nach fruehestem Spieltag, nicht nach Anlagedatum', () => {
    expect(result.columns.map((c) => c.name)).toEqual(['Saison 2025', 'Saison 2026']);
  });

  test('Zellen je Saison, null fuer nicht gespielt, Summe', () => {
    const pts = result.totalPoints;
    expect(row(pts, 'a').cells).toEqual([1, -1]);
    expect(row(pts, 'a').total).toBe(0);
    expect(row(pts, 'd').cells).toEqual([-1, null]);
    expect(row(pts, 'e').cells).toEqual([null, 1]);
    expect(row(pts, 'c').total).toBe(0);
  });

  test('Platzierungspunkte summiert und mit geteilten Raengen', () => {
    // 2025: a,b = 3 (geteilt Platz 1 -> n-rank+1 = 4), c,d = 2 (Platz 3)
    // 2026: c,e = 4, a,b = 2
    const pl = result.placementPoints;
    expect(row(pl, 'a').cells).toEqual([4, 2]);
    expect(row(pl, 'c').cells).toEqual([2, 4]);
    expect(row(pl, 'a').total).toBe(6);
    expect(row(pl, 'e').total).toBe(4);
    expect(row(pl, 'd').total).toBe(2);
    expect(pl.map((r) => r.rank)).toEqual([1, 1, 1, 4, 5]);
    // Bei Gleichstand alphabetisch
    expect(pl.slice(0, 3).map((r) => r.displayName)).toEqual(['Alice', 'Bob', 'Carol']);
  });

  test('Soli je Saison', () => {
    const res = calculateSeriesBreakdown({
      groups: [g2025],
      sheets: [
        sheet({
          id: 'solo',
          groupId: g2025.id,
          playedAt: '2025-03-01T00:00:00.000Z',
          players: [alice, bob, carol, dave],
          games: [soloWin('b', ['a', 'c', 'd'])],
        }),
      ],
      defaultMode: BockStackingMode.sequential,
      lookup,
    });
    expect(row(res.wonSoli, 'b').cells).toEqual([1]);
    expect(row(res.wonSoli, 'a').cells).toEqual([0]);
  });

  test('Gruppe ohne Boegen ergibt eine leere Spalte', () => {
    const leer = grp('Saison 2027', '2027-01-01T00:00:00.000Z');
    const res = calculateSeriesBreakdown({
      groups: [g2025, leer],
      sheets,
      defaultMode: BockStackingMode.sequential,
      lookup,
    });
    expect(res.columns.map((c) => c.name)).toEqual(['Saison 2025', 'Saison 2027']);
    expect(row(res.totalPoints, 'a').cells).toEqual([1, null]);
  });

  test('Vertretung wird dem Stammspieler in der Saison gutgeschrieben', () => {
    const withSub = calculateSeriesBreakdown({
      groups: [g2026],
      sheets: [{ ...sheets[0]!, substitutions: [{ substituteId: 'e', mainPlayerId: 'd' }] }],
      defaultMode: BockStackingMode.sequential,
      lookup,
      applySubstitutions: true,
    });
    expect(row(withSub.placementPoints, 'd').cells).toEqual([4]);
  });
});
