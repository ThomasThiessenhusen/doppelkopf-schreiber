/** Benachrichtigung ueber Boegen, die der Abgleich (inneres Repository) geaendert hat. */
type Listener = (sheetIds: string[]) => void;

const listeners = new Set<Listener>();

/** Meldet sich fuer geaenderte Bogen-IDs an; liefert die Abmeldung. */
export function subscribeSheetsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Ruft alle Zuhoerer auf (nur bei mindestens einer ID); Fehler eines Zuhoerers stoppen nichts. */
export function emitSheetsChanged(sheetIds: string[]): void {
  if (sheetIds.length === 0) return;
  for (const l of [...listeners]) {
    try {
      l(sheetIds);
    } catch (e) {
      console.warn('Zuhoerer fuer geaenderte Boegen fehlgeschlagen', e);
    }
  }
}
