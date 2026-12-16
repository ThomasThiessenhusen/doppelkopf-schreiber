import { repositories } from '@/application/stores/repositories';
import { deleteForAll, isAdmin, NotAdminError, rotateKey } from '@/application/sync/groupAdmin';
import { inviteLink } from '@/application/sync/shareGroup';
import { SyncOfflineError } from '@/data/sync/syncApi';
import { addEntry, baseState, fakeApi, mkGame, setupRepos } from './_syncFixtures';

beforeEach(async () => {
  await setupRepos();
});

test('rotateKey nach verlorener Antwort wiederholt mit demselben pendingKey', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm', groupKey: 'alt' }));
  const api = fakeApi();
  jest.spyOn(api, 'rotate').mockRejectedValueOnce(new SyncOfflineError('weg'));

  await expect(rotateKey('grp', api)).rejects.toBeInstanceOf(SyncOfflineError);
  const pending = (await repositories.syncState().loadGroup('grp'))!;
  expect(pending.groupKey).toBe('alt');
  expect(pending.pendingKey).toMatch(/^[0-9a-f]{32}$/);
  expect(api.rotate).toHaveBeenLastCalledWith('alt', 'adm', pending.pendingKey);

  const res = await rotateKey('grp', api);
  expect(api.rotate).toHaveBeenCalledTimes(2);
  expect(api.rotate).toHaveBeenLastCalledWith('alt', 'adm', pending.pendingKey);
  const after = (await repositories.syncState().loadGroup('grp'))!;
  expect(after.groupKey).toBe(pending.pendingKey);
  expect(after.pendingKey).toBeNull();
  expect(res.inviteLink).toBe(inviteLink(pending.pendingKey!));
});

test('rotateKey ohne Admin-Token -> Fehler, nichts gesendet', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: null }));
  const api = fakeApi();
  await expect(rotateKey('grp', api)).rejects.toBeInstanceOf(NotAdminError);
  expect(api.rotate).not.toHaveBeenCalled();
});

test('deleteForAll ohne Admin-Token -> Fehler, nichts gesendet', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: null }));
  const api = fakeApi();
  await expect(deleteForAll('grp', api)).rejects.toBeInstanceOf(NotAdminError);
  expect(api.deleteGroup).not.toHaveBeenCalled();
  expect(await repositories.syncState().loadGroup('grp')).not.toBeNull();
});

test('deleteForAll loescht auf dem Server und koppelt lokal ab, Daten bleiben', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm', groupKey: 'k' }));
  await repositories.syncState().saveOutboxEntry(addEntry(mkGame(), 1, 1));
  const api = fakeApi();
  await deleteForAll('grp', api);
  expect(api.deleteGroup).toHaveBeenCalledWith('k', 'adm');
  expect(await repositories.syncState().loadGroup('grp')).toBeNull();
  expect(await repositories.syncState().loadOutbox('grp')).toHaveLength(0);
});

test('deleteForAll: Serverfehler laesst die lokale Verbindung bestehen', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm' }));
  const api = fakeApi();
  jest.spyOn(api, 'deleteGroup').mockRejectedValueOnce(new SyncOfflineError('weg'));
  await expect(deleteForAll('grp', api)).rejects.toBeInstanceOf(SyncOfflineError);
  expect(await repositories.syncState().loadGroup('grp')).not.toBeNull();
});

test('isAdmin', async () => {
  expect(await isAdmin('grp')).toBe(false);
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm' }));
  expect(await isAdmin('grp')).toBe(true);
  await repositories.syncState().saveGroup(baseState({ adminToken: null }));
  expect(await isAdmin('grp')).toBe(false);
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm', status: 'unshared' }));
  expect(await isAdmin('grp')).toBe(false);
});
