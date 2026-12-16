/**
 * Sperre gegen doppeltes Absenden (Ruling 32 (5)): solange ein Aufruf laeuft, werden weitere
 * ignoriert (Ergebnis `undefined`). Ein zweiter Tipp auf "Speichern" legt so kein zweites Spiel an.
 */
export function createSubmitGuard(): <T>(fn: () => Promise<T>) => Promise<T | undefined> {
  let busy = false;
  return async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };
}
