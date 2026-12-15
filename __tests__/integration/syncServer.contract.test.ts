/**
 * Vertragstests gegen den echten Sync-Server (Strato). Laufen nur, wenn
 * SYNC_BASE_URL gesetzt ist, z. B. https://mein-naechster-urlaub.de
 * PowerShell: $env:SYNC_BASE_URL='https://mein-naechster-urlaub.de'; $env:SYNC_SPIKE_SECRET='<spike_secret aus config.php>'; npx jest syncServer
 */
import type {
  ChangeInput,
  CreateGroupResponse,
  PullResponse,
  PushResponse,
} from '../../src/data/sync/syncApiTypes';

const BASE = process.env.SYNC_BASE_URL?.replace(/\/$/, '');

const SPIKE_SECRET = process.env.SYNC_SPIKE_SECRET ?? '';

const suite = BASE ? describe : describe.skip;

let uidCounter = 0;
const uid = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${(uidCounter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const api = (path: string, init?: RequestInit): Promise<Response> => fetch(`${BASE}/api/v1/${path}`, init);

const postJson = (path: string, body: unknown): Promise<Response> =>
  api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function change(over: Partial<ChangeInput> = {}): ChangeInput {
  return {
    clientChangeId: uid('c'),
    kind: 'player',
    entityId: uid('e'),
    sheetId: null,
    baseVersion: 0,
    expectedGameNumber: null,
    forceAppend: false,
    deleted: false,
    payload: { name: 'Anna' },
    deviceName: 'Vertragstest',
    ...over,
  };
}

async function createGroup(initial: ChangeInput[] = []): Promise<CreateGroupResponse> {
  const res = await postJson('groups', { name: 'Vertragstest', deviceName: 'Vertragstest', initial });
  expect(res.status).toBe(201);
  return (await res.json()) as CreateGroupResponse;
}

async function push(key: string, changes: ChangeInput[]): Promise<PushResponse> {
  const res = await postJson(`groups/${key}/changes`, { changes });
  expect(res.status).toBe(200);
  return (await res.json()) as PushResponse;
}

async function pull(key: string, after = 0): Promise<PullResponse> {
  const res = await api(`groups/${key}/changes?after=${after}`);
  expect(res.status).toBe(200);
  return (await res.json()) as PullResponse;
}

suite('sync server contract', () => {
  describe('spike', () => {
    it('antwortet per HTTPS mit PHP 8.4 und MariaDB', async () => {
      const res = await fetch(`${BASE}/spike.php?action=info`, {
        headers: { 'X-Admin-Token': 'abc123', 'X-Spike-Secret': SPIKE_SECRET },
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(BASE).toMatch(/^https:/);
      expect(String(body['phpVersion'])).toMatch(/^8\.4/);
      expect(body['pdoMariaDbOk']).toBe(true);
      expect(String(body['dbVersion'])).toMatch(/MariaDB/i);
      expect(body['headerSeen']).toBe('abc123');
    });

    it('spike.php ohne Geheimnis liefert 403 und keine Details', async () => {
      const res = await fetch(`${BASE}/spike.php?action=info`);
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toMatch(/8\.4|MariaDB/);
    });

    it('20 parallele Zaehler-Aufrufe liefern 20 verschiedene, lueckenlose Werte', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, async () => {
          const res = await fetch(`${BASE}/spike.php?action=counter`, {
            headers: { 'X-Spike-Secret': SPIKE_SECRET },
          });
          return ((await res.json()) as { n: number }).n;
        }),
      );
      const sorted = [...results].sort((a, b) => a - b);
      const first = sorted[0]!;
      expect(sorted).toEqual(Array.from({ length: 20 }, (_, i) => first + i));
    });
  });

  describe('api', () => {
    it('unbekannte Route liefert 404 mit JSON {error}', async () => {
      const res = await fetch(`${BASE}/api/v1/nope`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/);
      expect(await res.json()).toEqual({ error: 'not_found' });
    });
  });

  describe('Gruppen und Aenderungen', () => {
    it('Gruppe anlegen liefert 32-stelligen Hex-Schluessel, Admin-Token und seq >= 0', async () => {
      const g = await createGroup();
      expect(g.groupKey).toMatch(/^[0-9a-f]{32}$/);
      expect(g.adminToken).toMatch(/^[0-9a-f]{32}$/);
      expect(g.adminToken).not.toBe(g.groupKey);
      expect(typeof g.seq).toBe('number');
      expect(g.seq).toBeGreaterThanOrEqual(0);
    });

    it('initial-Aenderungen erscheinen bei pull(after=0) in aufsteigender seq', async () => {
      const a = change();
      const b = change({ payload: { name: 'Bernd' } });
      const g = await createGroup([a, b]);
      const p = await pull(g.groupKey);
      expect(p.changes.map((c) => c.entityId)).toEqual([a.entityId, b.entityId]);
      expect(p.changes[0]!.seq).toBeLessThan(p.changes[1]!.seq);
      expect(p.changes[1]!.payload).toEqual({ name: 'Bernd' });
      expect(p.seq).toBe(p.changes[1]!.seq);
      expect(p.seq).toBe(g.seq);
      expect((await pull(g.groupKey, p.changes[0]!.seq)).changes.map((c) => c.entityId)).toEqual([b.entityId]);
    });

    it('push mit neuer Entitaet: applied, version 1; gleiche clientChangeId nochmal: duplicate mit identischem seq/version', async () => {
      const g = await createGroup();
      const c = change();
      const first = await push(g.groupKey, [c]);
      expect(first.results[0]).toMatchObject({ clientChangeId: c.clientChangeId, status: 'applied', version: 1 });
      const again = await push(g.groupKey, [c]);
      expect(again.results[0]).toMatchObject({
        status: 'duplicate',
        seq: first.results[0]!.seq,
        version: first.results[0]!.version,
      });
      expect((await pull(g.groupKey)).changes).toHaveLength(1);
    });

    it('push mit baseVersion 1 auf Version 1 -> applied, version 2; mit veralteter baseVersion 1 -> version_conflict', async () => {
      const g = await createGroup();
      const c = change();
      await push(g.groupKey, [c]);
      const upd = await push(g.groupKey, [change({ entityId: c.entityId, baseVersion: 1, payload: { name: 'Anne' } })]);
      expect(upd.results[0]).toMatchObject({ status: 'applied', version: 2 });
      const stale = await push(g.groupKey, [change({ entityId: c.entityId, baseVersion: 1, payload: { name: 'Anja' } })]);
      expect(stale.results[0]).toMatchObject({ status: 'version_conflict', seq: null });
      expect(stale.seq).toBe(upd.seq);
    });

    it('20 parallele pushes auf dieselbe Gruppe liefern 20 verschiedene, lueckenlose seq', async () => {
      const g = await createGroup();
      const results = await Promise.all(Array.from({ length: 20 }, () => push(g.groupKey, [change()])));
      const seqs = results.map((r) => r.results[0]!.seq!).sort((x, y) => x - y);
      expect(seqs).toEqual(Array.from({ length: 20 }, (_, i) => g.seq + 1 + i));
    }, 30000);

    it('geloeschtes Spiel (deleted: true) erscheint als Tombstone im pull, nicht als fehlend', async () => {
      const sheetId = uid('s');
      const g = await createGroup([change({ kind: 'sheet', entityId: sheetId, payload: { name: 'Bogen 1' } })]);
      const game = change({ kind: 'game', sheetId, expectedGameNumber: 1, payload: { points: 3 } });
      await push(g.groupKey, [game]);
      const del = await push(g.groupKey, [
        change({ kind: 'game', entityId: game.entityId, sheetId, baseVersion: 1, deleted: true, payload: null }),
      ]);
      expect(del.results[0]).toMatchObject({ status: 'applied', version: 2 });
      const p = await pull(g.groupKey);
      const last = p.changes[p.changes.length - 1]!;
      expect(last).toMatchObject({ kind: 'game', entityId: game.entityId, sheetId, deleted: true, version: 2 });
    });
  });
});
