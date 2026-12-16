import { gameToJson, type Game } from '@/domain/models/game';
import { allGames, gameSheetToJson, type GameSheet } from '@/domain/models/gameSheet';

/** Logische Aenderung an einem Bogen; Task 5 uebersetzt sie in Server-Eintraege. */
export type SheetOp =
  | { kind: 'sheetUpsert'; sheet: GameSheet }
  | { kind: 'sheetDelete'; sheetId: string }
  | { kind: 'gameAdd'; sheetId: string; game: Game }
  | { kind: 'gameUpdate'; sheetId: string; game: Game }
  | { kind: 'gameDelete'; sheetId: string; gameId: string };

/** Bogenkopf als vergleichbarer String: alles ausser Runden und Verwaltungsfelder. */
function headKey(sheet: GameSheet): string {
  const { rounds: _rounds, updatedAt: _updatedAt, dirty: _dirty, ...head } = gameSheetToJson(sheet);
  return JSON.stringify(head);
}

/**
 * Vergleicht alten und neuen Stand eines Bogens (Spiele per `id`, inhaltlich per JSON).
 * Reihenfolge der Ops: Bogenkopf, Loeschungen, Aenderungen, neue Spiele in Eingabereihenfolge.
 */
export function diffSheet(before: GameSheet | null, after: GameSheet | null): SheetOp[] {
  if (before === null && after === null) return [];
  if (after === null) return [{ kind: 'sheetDelete', sheetId: before!.id }];

  const ops: SheetOp[] = [];
  if (before === null || headKey(before) !== headKey(after)) {
    ops.push({ kind: 'sheetUpsert', sheet: after });
  }

  const oldGames = new Map<string, Game>();
  if (before !== null) {
    for (const g of allGames(before)) oldGames.set(g.id, g);
  }
  const newGames = [...allGames(after)];
  const newIds = new Set(newGames.map((g) => g.id));

  for (const id of oldGames.keys()) {
    if (!newIds.has(id)) ops.push({ kind: 'gameDelete', sheetId: after.id, gameId: id });
  }
  for (const game of newGames) {
    const old = oldGames.get(game.id);
    if (old !== undefined && JSON.stringify(gameToJson(old)) !== JSON.stringify(gameToJson(game))) {
      ops.push({ kind: 'gameUpdate', sheetId: after.id, game });
    }
  }
  for (const game of newGames) {
    if (!oldGames.has(game.id)) ops.push({ kind: 'gameAdd', sheetId: after.id, game });
  }
  return ops;
}
