import type { LocalStorage } from '@/data/local/localStorage';
import {
  compareSheetsByPlayedAtDesc,
  gameSheetFromJson,
  gameSheetToJson,
  type GameSheet,
} from '@/domain/models/gameSheet';

export interface GameSheetRepository {
  loadAll(): Promise<readonly GameSheet[]>;
  load(id: string): Promise<GameSheet | null>;
  save(sheet: GameSheet): Promise<void>;
  /**
   * Speichert eine Bearbeitung: `base` = Stand, auf dem `edited` beruht. Liefert den gespeicherten
   * Stand (in geteilten Gruppen: die eigene Aenderung auf den aktuellen Stand angewendet).
   */
  saveEdit(base: GameSheet, edited: GameSheet): Promise<GameSheet>;
  delete(id: string): Promise<void>;
}

/**
 * JSON-File-Storage-Implementierung von `GameSheetRepository`. Pro
 * Spielbogen eine Datei unter der Collection `game_sheets`. `loadAll()`
 * sortiert absteigend nach `playedAt` — neuester Spieltag zuerst.
 */
export function createLocalGameSheetRepository(
  storage: LocalStorage,
): GameSheetRepository {
  const COLLECTION = 'game_sheets';

  return {
    async loadAll() {
      const raw = await storage.readAll(COLLECTION);
      const sheets: GameSheet[] = [];
      for (const item of raw) {
        try {
          sheets.push(gameSheetFromJson(item));
        } catch {
          // Beschaedigter Bogen — defensiv ueberspringen, damit der Rest weiterhin
          // geladen werden kann (gleiche Politik wie jsonFileStorage.readAll).
        }
      }
      sheets.sort(compareSheetsByPlayedAtDesc);
      return sheets;
    },
    async load(id) {
      const raw = await storage.readOne(COLLECTION, id);
      return raw === null ? null : gameSheetFromJson(raw);
    },
    async save(sheet) {
      await storage.write(COLLECTION, sheet.id, gameSheetToJson(sheet));
    },
    async saveEdit(_base, edited) {
      await storage.write(COLLECTION, edited.id, gameSheetToJson(edited));
      return edited;
    },
    async delete(id) {
      await storage.delete(COLLECTION, id);
    },
  };
}
