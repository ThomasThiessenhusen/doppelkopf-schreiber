import { totalGames, type GameSheet } from '@/domain/models/gameSheet';
import type { PlayerLookup } from '@/domain/models/playerLookup';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import type { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { calculateGroupRankings } from '@/domain/scoring/groupRankingCalculator';
import type { RankingEntry } from '@/domain/scoring/groupRankings';

/** Eine Spalte der Aufschluesselung: eine Gruppe (Saison oder Turnier) der Serie. */
export interface SeriesColumn {
  readonly groupId: string;
  readonly name: string;
}

/** Eine Zeile: ein Spieler mit seinem Wert je Spalte und der Summe. */
export interface SeriesRow {
  readonly playerId: string;
  readonly displayName: string;
  /** Wert je Spalte (Reihenfolge wie `columns`); `null` = hat in dieser Gruppe nicht gespielt. */
  readonly cells: readonly (number | null)[];
  readonly total: number;
  /** 1-basiert, geteilte Raenge bei Gleichstand (1, 1, 3 …). */
  readonly rank: number;
}

export interface SeriesBreakdown {
  readonly columns: readonly SeriesColumn[];
  readonly placementPoints: readonly SeriesRow[];
  readonly totalPoints: readonly SeriesRow[];
  readonly wonSoli: readonly SeriesRow[];
}

export interface CalculateSeriesBreakdownInput {
  /** Gruppen der Serie (Reihenfolge egal). */
  groups: readonly SheetGroup[];
  /** Alle Boegen; gezaehlt werden nur die der uebergebenen Gruppen. */
  sheets: readonly GameSheet[];
  defaultMode: BockStackingMode;
  lookup: PlayerLookup;
  applySubstitutions?: boolean;
}

/**
 * Aufschluesselung einer Serie: je Gruppe die Ranglisten aus `calculateGroupRankings`,
 * zusammengestellt als Spieler × Gruppe mit Summe. Spalten chronologisch nach dem
 * fruehesten Spieltag der Gruppe, ersatzweise nach `createdAt` der Gruppe.
 * Reine Funktion — kein I/O.
 */
export function calculateSeriesBreakdown(input: CalculateSeriesBreakdownInput): SeriesBreakdown {
  const { groups, sheets, defaultMode, lookup } = input;
  const applySubstitutions = input.applySubstitutions ?? false;

  const sheetsByGroup = new Map<string, GameSheet[]>();
  for (const g of groups) sheetsByGroup.set(g.id, []);
  for (const s of sheets) {
    if (s.groupId === null) continue;
    sheetsByGroup.get(s.groupId)?.push(s);
  }

  const startOf = (g: SheetGroup): number => {
    const played = (sheetsByGroup.get(g.id) ?? [])
      .filter((s) => totalGames(s) > 0)
      .map((s) => s.playedAt.getTime());
    return played.length > 0 ? Math.min(...played) : g.createdAt.getTime();
  };
  const ordered = [...groups].sort(
    (a, b) => startOf(a) - startOf(b) || a.name.localeCompare(b.name),
  );

  const perGroup = ordered.map((g) =>
    calculateGroupRankings({
      sheets: sheetsByGroup.get(g.id) ?? [],
      defaultMode,
      lookup,
      applySubstitutions,
    }),
  );

  return {
    columns: ordered.map((g) => ({ groupId: g.id, name: g.name })),
    placementPoints: toRows(perGroup.map((r) => r.placementPoints)),
    totalPoints: toRows(perGroup.map((r) => r.totalPoints)),
    wonSoli: toRows(perGroup.map((r) => r.wonSoli)),
  };
}

function toRows(perColumn: readonly (readonly RankingEntry[])[]): SeriesRow[] {
  const names = new Map<string, string>();
  const cells = new Map<string, (number | null)[]>();
  perColumn.forEach((entries, col) => {
    for (const e of entries) {
      if (!names.has(e.playerId)) names.set(e.playerId, e.displayName);
      let row = cells.get(e.playerId);
      if (row === undefined) {
        row = perColumn.map(() => null);
        cells.set(e.playerId, row);
      }
      row[col] = e.value;
    }
  });

  const unranked = [...cells.entries()].map(([playerId, row]) => ({
    playerId,
    displayName: names.get(playerId) ?? playerId,
    cells: row,
    total: row.reduce<number>((sum, v) => sum + (v ?? 0), 0),
  }));
  unranked.sort((a, b) => b.total - a.total || a.displayName.localeCompare(b.displayName));

  let rank = 0;
  let last: number | null = null;
  return unranked.map((r, i) => {
    if (r.total !== last) {
      rank = i + 1;
      last = r.total;
    }
    return { ...r, rank };
  });
}
