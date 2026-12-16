import type { FocusMode } from '@/application/sync/syncStore';

/** Fokuswunsch eines eingebundenen Bildschirms (useGroupSync). */
export interface FocusRequest {
  readonly groupId: string | null;
  readonly mode: 'sheetOpen' | 'foreground';
}

/**
 * Fokus fuer den syncStore aus allen angemeldeten Wuenschen (Reihenfolge = Anmeldung): im
 * Hintergrund kein Takt; sonst gewinnt der zuletzt geoeffnete Bogen einer geteilten Gruppe, ohne
 * ihn gilt "Vordergrund". `null` = niemand angemeldet.
 */
export function effectiveFocus(
  requests: readonly FocusRequest[],
  appState: string,
): { groupId: string | null; mode: FocusMode } | null {
  if (requests.length === 0) return null;
  if (appState === 'background') return { groupId: null, mode: 'background' };
  const sheet = [...requests].reverse().find((r) => r.mode === 'sheetOpen' && r.groupId !== null);
  return sheet !== undefined
    ? { groupId: sheet.groupId, mode: 'sheetOpen' }
    : { groupId: null, mode: 'foreground' };
}
