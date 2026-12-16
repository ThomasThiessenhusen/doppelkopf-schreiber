import { useEffect } from 'react';
import { AppState, type AppStateStatus, type NativeEventSubscription } from 'react-native';

import { useSyncStore } from '@/application/sync/syncStore';
import { effectiveFocus, type FocusRequest } from '@/presentation/hooks/groupSyncFocus';

/**
 * Angemeldete Fokuswuensche aller eingebundenen Bildschirme (Reihenfolge = Anmeldung). Der
 * syncStore kennt nur einen Fokus; der zuletzt angemeldete offene Bogen gewinnt, sonst gilt
 * "Vordergrund". Im Hintergrund laeuft kein Takt.
 */
const requests = new Map<number, FocusRequest>();
let nextKey = 1;
let appState: AppStateStatus = AppState.currentState ?? 'active';
let subscription: NativeEventSubscription | null = null;

function apply(): void {
  const focus = effectiveFocus([...requests.values()], appState);
  if (focus !== null) useSyncStore.getState().setFocus(focus.groupId, focus.mode);
}

function onAppStateChange(next: AppStateStatus): void {
  // 'inactive' (iOS: Kontrollzentrum, Wechsel) zaehlt nicht als Hintergrund.
  const wasBackground = appState === 'background';
  appState = next;
  if ((next === 'background') !== wasBackground) apply();
}

/**
 * Meldet den Abgleich-Takt an: `sheetOpen` = Bogen der Gruppe `groupId` ist offen (3 s),
 * `foreground` = App im Vordergrund (60 s fuer alle geteilten Gruppen). Haengt an AppState
 * (Hintergrund -> kein Takt). Beim Verlassen faellt der Fokus auf den naechsten Wunsch zurueck.
 */
export function useGroupSync(groupId: string | null, mode: 'sheetOpen' | 'foreground'): void {
  useEffect(() => {
    const key = nextKey++;
    requests.set(key, { groupId, mode });
    if (subscription === null) subscription = AppState.addEventListener('change', onAppStateChange);
    apply();
    return () => {
      requests.delete(key);
      if (requests.size === 0) {
        subscription?.remove();
        subscription = null;
        useSyncStore.getState().setFocus(null, 'background');
        return;
      }
      apply();
    };
  }, [groupId, mode]);
}
