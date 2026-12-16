/** Ende der Promise-Kette je Gruppe (schluckt Fehler, damit die Kette weiterlaeuft). */
const tails = new Map<string, Promise<void>>();

/**
 * Fuehrt `fn` exklusiv fuer `groupId` aus: Abgleich-Durchgaenge, Entscheidungen und (ab Task 8)
 * die Erfassung lokaler Aenderungen laufen nacheinander, nie verschraenkt. Nicht verschachteln:
 * ein `withGroupLock` derselben Gruppe innerhalb von `fn` wartet auf sich selbst.
 */
export function withGroupLock<T>(groupId: string, fn: () => Promise<T>): Promise<T> {
  const prev = tails.get(groupId) ?? Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(groupId, tail);
  void tail.then(() => {
    if (tails.get(groupId) === tail) tails.delete(groupId);
  });
  return run;
}
