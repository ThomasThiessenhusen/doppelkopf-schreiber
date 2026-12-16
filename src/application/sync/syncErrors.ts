/**
 * Typisierte Fehler des Abgleichs fuer die UI (Ruling 32): ein Aufruf trifft auf einen Eintrag oder
 * eine Frage, die inzwischen erledigt ist; die UI laedt dann nur neu statt einen Fehler zu zeigen.
 */

/** Der Ausgangseintrag ist weg oder seine Entscheidung ist schon geklaert. */
export class EntryGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EntryGoneError';
  }
}

/** Es gibt keine offene Spielerfrage (mehr) fuer die Gruppe. */
export class NoOpenQuestionError extends Error {
  constructor() {
    super('keine offene Spielerfrage');
    this.name = 'NoOpenQuestionError';
  }
}

/** true, wenn ein resolve*-/answerQuestion-Aufruf nur an einem inzwischen erledigten Stand scheiterte. */
export function isStaleSyncError(e: unknown): boolean {
  return e instanceof EntryGoneError || e instanceof NoOpenQuestionError;
}
