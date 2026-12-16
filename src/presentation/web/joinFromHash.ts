/** Nativ gibt es kein URL-Fragment beim Start; der Web-Build ueberschreibt das in `joinFromHash.web.ts`. */
export function readJoinKeyFromHash(): string | null {
  return null;
}
