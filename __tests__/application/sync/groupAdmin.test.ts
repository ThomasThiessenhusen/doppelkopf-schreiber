import { repositories } from '@/application/stores/repositories';
import { deleteForAll, isAdmin, NotAdminError, rotateKey } from '@/application/sync/groupAdmin';
import { inviteLink } from '@/application/sync/shareGroup';
import { runSync } from '@/application/sync/syncRunner';
import { SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';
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

const PENDING = 'b'.repeat(32);

test('verlorene rotate-Antwort, Poll mit 404, danach gelingt rotateKey und die Gruppe bleibt geteilt', async () => {
  await repositories.syncState().saveGroup(baseState({ adminToken: 'adm', groupKey: 'alt' }));
  const lost = fakeApi();
  jest.spyOn(lost, 'rotate').mockRejectedValueOnce(new SyncOfflineError('weg'));
  await expect(rotateKey('grp', lost)).rejects.toBeInstanceOf(SyncOfflineError);
  const pendingKey = (await repositories.syncState().loadGroup('grp'))!.pendingKey!;

  // Poll: auch die Wiederholung der Erneuerung bekommt 404 -> nie 'unshared'.
  const poll = fakeApi();
  jest.spyOn(poll, 'rotate').mockRejectedValue(new SyncHttpError(404, 'not_found', null, null));
  expect(await runSync('grp', poll)).toEqual({ kind: 'offline' });
  expect((await repositories.syncState().loadGroup('grp'))!.status).toBe('shared');

  const api = fakeApi();
  const res = await rotateKey('grp', api);
  expect(api.rotate).toHaveBeenCalledWith('alt', 'adm', pendingKey);
  expect(res.inviteLink).toBe(inviteLink(pendingKey));
  const st = (await repositories.syncState().loadGroup('grp'))!;
  expect([st.status, st.groupKey, st.pendingKey]).toEqual(['shared', pendingKey, null]);
});

test('rotateKey stellt eine wegen 404 abgekoppelte Gruppe mit pendingKey wieder her', async () => {
  await repositories.syncState().saveGroup(
    baseState({ adminToken: 'adm', groupKey: 'alt', status: 'unshared', pendingKey: PENDING }),
  );
  const api = fakeApi();
  await rotateKey('grp', api);
  expect(api.rotate).toHaveBeenCalledWith('alt', 'adm', PENDING);
  const st = (await repositories.syncState().loadGroup('grp'))!;
  expect([st.status, st.groupKey, st.pendingKey]).toEqual(['shared', PENDING, null]);
});

test('runSync schliesst eine offene Schluesselerneuerung selbst ab', async () => {
  await repositories.syncState().saveGroup(
    baseState({ adminToken: 'adm', groupKey: 'alt', pendingKey: PENDING }),
  );
  const api = fakeApi();
  expect((await runSync('grp', api)).kind).toBe('ok');
  expect(api.rotate).toHaveBeenCalledWith('alt', 'adm', PENDING);
  expect(api.pullAll).toHaveBeenCalledWith(PENDING, 0);
  const st = (await repositories.syncState().loadGroup('grp'))!;
  expect([st.groupKey, st.pendingKey, st.status]).toEqual([PENDING, null, 'shared']);
});
