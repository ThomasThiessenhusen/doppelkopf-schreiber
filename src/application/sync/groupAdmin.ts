import { repositories } from '@/application/stores/repositories';
import { withGroupLock } from '@/application/sync/groupLock';
import { inviteLink, newSecret } from '@/application/sync/shareGroup';
import { useSyncStore } from '@/application/sync/syncStore';
import type { SyncApi } from '@/data/sync/syncApi';
import type { SharedGroupState } from '@/data/sync/syncState';

/** Die Aktion verlangt das Admin-Token der Gruppe, dieses Geraet hat es nicht (nichts gesendet). */
export class NotAdminError extends Error {
  constructor(groupId: string) {
    super(`Kein Admin-Token fuer Gruppe ${groupId}`);
    this.name = 'NotAdminError';
  }
}

async function adminState(groupId: string): Promise<SharedGroupState & { adminToken: string }> {
  const state = await repositories.syncState().loadGroup(groupId);
  // Ruling 28 (a): 'unshared' mit offenem pendingKey (404 nach verlorener Antwort) ist erlaubt.
  const resumable = state !== null && state.status === 'unshared' && state.pendingKey !== null;
  if (state === null || (state.status !== 'shared' && !resumable) || state.adminToken === null) {
    throw new NotAdminError(groupId);
  }
  return state as SharedGroupState & { adminToken: string };
}

/** Ist dieses Geraet Admin der (geteilten) Gruppe, d. h. kennt es das Admin-Token? */
export async function isAdmin(groupId: string): Promise<boolean> {
  const state = await repositories.syncState().loadGroup(groupId);
  return state !== null && state.status === 'shared' && state.adminToken !== null;
}

/**
 * Erneuert den Gruppenschluessel (nur Admin). Der neue Schluessel wird als `pendingKey` gespeichert,
 * bevor er gesendet wird; geht die Antwort verloren, wiederholt der naechste Aufruf mit demselben
 * Schluessel (der Server antwortet auf dieselbe Wiederholung mit 200). Erst nach Erfolg wird er
 * zum `groupKey`. Gibt den neuen Einladungslink zurueck.
 */
export async function rotateKey(groupId: string, api: SyncApi): Promise<{ inviteLink: string }> {
  const newKey = await withGroupLock(groupId, async () => {
    const sync = repositories.syncState();
    let state = await adminState(groupId);
    if (state.pendingKey === null) {
      let next = newSecret();
      while (next === state.groupKey || next === state.adminToken) next = newSecret();
      state = { ...state, pendingKey: next };
      await sync.saveGroup(state);
    }
    const pendingKey = state.pendingKey!;
    await api.rotate(state.groupKey, state.adminToken, pendingKey);
    await sync.saveGroup({ ...state, groupKey: pendingKey, pendingKey: null, status: 'shared' });
    return pendingKey;
  });
  return { inviteLink: inviteLink(newKey) };
}

/**
 * Loescht die Gruppe fuer alle auf dem Server (nur Admin) und koppelt sie danach lokal ab;
 * die lokalen Daten bleiben.
 */
export async function deleteForAll(groupId: string, api: SyncApi): Promise<void> {
  await withGroupLock(groupId, async () => {
    const state = await adminState(groupId);
    await api.deleteGroup(state.groupKey, state.adminToken);
  });
  await useSyncStore.getState().detachLocal(groupId);
}
