import { useEffect, useState } from 'react';

import { subscribeSheetsChanged, useSyncStore } from '@/application/sync/syncStore';

/**
 * Schmales Neulade-Signal: aendert sich nur nach einem erfolgreichen Abgleich (lastSyncAt je
 * Gruppe), beim Status "nicht mehr geteilt" oder wenn der Abgleich Boegen geaendert hat — nicht bei
 * jedem Statuswechsel syncing/idle.
 */
export function useSyncTick(): string {
  const syncKey = useSyncStore((s) =>
    Object.entries(s.byGroup)
      .map(([id, v]) => `${id}:${v.lastSyncAt?.getTime() ?? 0}:${v.status === 'unshared' ? 'u' : ''}`)
      .join('|'),
  );
  const [sheetsTick, setSheetsTick] = useState(0);
  useEffect(() => subscribeSheetsChanged(() => setSheetsTick((n) => n + 1)), []);
  return `${syncKey}#${sheetsTick}`;
}
