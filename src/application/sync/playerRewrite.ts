import { repositories } from '@/application/stores/repositories';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { referencedPlayerIds, type GameSheet } from '@/domain/models/gameSheet';

/**
 * Umschreiben lokaler Spieler-IDs in den Boegen einer Gruppe (aus groupPlayers herausgeloest,
 * damit auch der syncStore es nutzen kann, Ruling 32 (4)).
 */

/** Zusammenfuehren (oder Verknuepfen) ginge nur, wenn ein Bogen beide lokale Spieler enthaelt. */
export class MergeConflictError extends Error {
  constructor() {
    super('Ein Bogen der Gruppe enthaelt beide Spieler gleichzeitig');
    this.name = 'MergeConflictError';
  }
}

/** Ersetzt die lokale Spieler-ID `from` durch `to` in Kopf, Spielen und Vertretungen. */
function replacePlayer(sheet: GameSheet, from: string, to: string): GameSheet {
  const swap = (id: string): string => (id === from ? to : id);
  const rounds = sheet.rounds.map((r) => ({
    ...r,
    games: r.games.map((g): Game => {
      const points =
        g.pointsByPlayerId === undefined
          ? {}
          : {
              pointsByPlayerId: Object.fromEntries(
                Object.entries(g.pointsByPlayerId).map(([k, v]) => [swap(k), v]),
              ),
            };
      return {
        ...g,
        rePlayerIds: g.rePlayerIds.map(swap),
        contraPlayerIds: g.contraPlayerIds.map(swap),
        sittingOutPlayerId: g.sittingOutPlayerId === null ? null : swap(g.sittingOutPlayerId),
        ...points,
      };
    }),
  }));
  return {
    ...sheet,
    rounds,
    playerIds: sheet.playerIds.map(swap),
    substitutions: sheet.substitutions.map((s) => ({
      substituteId: swap(s.substituteId),
      mainPlayerId: swap(s.mainPlayerId),
    })),
    updatedAt: new Date(),
    dirty: true,
  };
}

/**
 * Plant das Umschreiben lokaler Spieler-IDs in den Boegen der Gruppe. Wirft MergeConflictError,
 * wenn ein Bogen beide Spieler enthaelt (Ergebnis waere ein doppelter Spieler).
 */
export async function planRewrite(
  groupId: string,
  from: string,
  to: string,
): Promise<{ before: GameSheet; after: GameSheet }[]> {
  const sheets = (await repositories.rawGameSheet().loadAll()).filter((s) => s.groupId === groupId);
  const plan: { before: GameSheet; after: GameSheet }[] = [];
  for (const before of sheets) {
    const ids = referencedPlayerIds(before);
    if (!ids.includes(from)) continue;
    if (ids.includes(to)) throw new MergeConflictError();
    plan.push({ before, after: replacePlayer(before, from, to) });
  }
  return plan;
}

/**
 * Speichert State, Eintraege und Boegen; scheitert ein Schritt, wird alles Geschriebene
 * zurueckgenommen (Boegen, Eintraege, State).
 */
export async function commitRewrite(
  before: SharedGroupState,
  after: SharedGroupState,
  entries: readonly OutboxEntry[],
  sheets: readonly { before: GameSheet; after: GameSheet }[],
): Promise<void> {
  const syncState = repositories.syncState();
  const sheetRepo = repositories.rawGameSheet();
  const savedEntries: OutboxEntry[] = [];
  const savedSheets: GameSheet[] = [];
  let stateSaved = false;
  try {
    await syncState.saveGroup(after);
    stateSaved = true;
    for (const e of entries) {
      await syncState.saveOutboxEntry(e);
      savedEntries.push(e);
    }
    for (const s of sheets) {
      await sheetRepo.save(s.after);
      savedSheets.push(s.before);
    }
  } catch (err) {
    for (const s of savedSheets) await sheetRepo.save(s);
    for (const e of savedEntries) await syncState.deleteOutboxEntry(e.id);
    if (stateSaved) await syncState.saveGroup(before);
    throw err;
  }
}
