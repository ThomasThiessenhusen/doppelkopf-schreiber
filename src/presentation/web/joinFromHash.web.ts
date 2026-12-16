const JOIN_RE = /^#join=([0-9a-f]{32})$/i;

/**
 * Liest `#join=<key>` aus der Adresse und entfernt das Fragment per `history.replaceState`,
 * damit der Schluessel nicht in Verlauf oder Lesezeichen bleibt. Ungueltige Schluessel -> `null`.
 */
export function readJoinKeyFromHash(): string | null {
  if (typeof window === 'undefined') return null;
  const hash = window.location.hash;
  if (!hash.startsWith('#join=')) return null;
  const m = JOIN_RE.exec(hash);
  window.history.replaceState(
    window.history.state,
    '',
    window.location.pathname + window.location.search,
  );
  return m === null ? null : m[1]!.toLowerCase();
}
