/**
 * Vertragstests gegen den echten Sync-Server (Strato). Laufen nur, wenn
 * SYNC_BASE_URL gesetzt ist, z. B. https://mein-naechster-urlaub.de
 * PowerShell: $env:SYNC_BASE_URL='https://mein-naechster-urlaub.de'; npx jest syncServer
 * Ohne Zugang zur Domain (Firmennetz): GitHub-Workflow sync-spike.yml (gh workflow run sync-spike.yml).
 */
import type {
  ChangeInput,
  CreateGroupResponse,
  PullResponse,
  PushResponse,
} from '../../src/data/sync/syncApiTypes';

const BASE = process.env.SYNC_BASE_URL?.replace(/\/$/, '');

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

/** Von den Tests angelegte Gruppen; afterAll loescht sie wieder (Schluessel kann sich per rotate aendern). */
const createdGroups: { groupKey: string; adminToken: string }[] = [];

/** 32 Hex-Zeichen (im Test reicht Math.random; die App nimmt expo-crypto). */
const hex32 = (): string => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

/** Body fuer POST /groups: Schluessel und Admin-Token erzeugt der Client. */
const groupBody = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  groupKey: hex32(),
  adminToken: hex32(),
  name: 'Vertragstest',
  deviceName: 'Vertragstest',
  initial: [],
  ...over,
});

async function createGroup(initial: ChangeInput[] = []): Promise<CreateGroupResponse> {
  const body = groupBody({ initial });
  const res = await postJson('groups', body);
  expect(res.status).toBe(201);
  const g = (await res.json()) as CreateGroupResponse;
  expect(g.groupKey).toBe(body['groupKey']);
  createdGroups.push({ groupKey: g.groupKey, adminToken: g.adminToken });
  return g;
}

const deleteGroup = (key: string, token?: string): Promise<Response> =>
  api(`groups/${key}`, { method: 'DELETE', headers: token === undefined ? {} : { 'X-Admin-Token': token } });

const rotateGroup = (key: string, token: string, newKey: string = hex32()): Promise<Response> =>
  api(`groups/${key}/rotate`, {
    method: 'POST',
    headers: { 'X-Admin-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ groupKey: newKey }),
  });

const newGame = (sheetId: string, expectedGameNumber: number, over: Partial<ChangeInput> = {}): ChangeInput =>
  change({ kind: 'game', sheetId, expectedGameNumber, payload: { points: 1 }, ...over });

async function push(key: string, changes: ChangeInput[]): Promise<PushResponse> {
  const res = await postJson(`groups/${key}/changes`, { changes });
  expect(res.status).toBe(200);
  return (await res.json()) as PushResponse;
}

async function pull(key: string, after = 0, limit?: number): Promise<PullResponse> {
  const res = await api(`groups/${key}/changes?after=${after}${limit === undefined ? '' : `&limit=${limit}`}`);
  expect(res.status).toBe(200);
  return (await res.json()) as PullResponse;
}

suite('sync server contract', () => {
  afterAll(async () => {
    await Promise.all(createdGroups.map((g) => deleteGroup(g.groupKey, g.adminToken).catch(() => undefined)));
  });

  describe('api', () => {
    it('laeuft ueber HTTPS; der Hosting-Spike ist vom Server entfernt', async () => {
      expect(BASE).toMatch(/^https:/);
      expect((await fetch(`${BASE}/spike.php?action=info`)).status).toBe(404);
    });

    it('unbekannte Route liefert 404 mit JSON {error}', async () => {
      const res = await fetch(`${BASE}/api/v1/nope`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/);
      expect(await res.json()).toEqual({ error: 'not_found' });
    });
  });

  describe('Gruppen und Aenderungen', () => {
    it('Gruppe anlegen mit Schluessel und Admin-Token vom Client: 201, gleiche Werte zurueck, seq >= 0', async () => {
      const body = groupBody();
      const res = await postJson('groups', body);
      expect(res.status).toBe(201);
      const g = (await res.json()) as CreateGroupResponse;
      createdGroups.push({ groupKey: g.groupKey, adminToken: g.adminToken });
      expect(g).toEqual({ groupKey: body['groupKey'], adminToken: body['adminToken'], seq: 0 });
    });

    it('Anlegen wiederholen (verlorene Antwort) ist idempotent: gleiche Antwort, Anfangsdaten nur einmal', async () => {
      const body = groupBody({ initial: [change(), change()] });
      const first = await postJson('groups', body);
      expect(first.status).toBe(201);
      const g = (await first.json()) as CreateGroupResponse;
      createdGroups.push({ groupKey: g.groupKey, adminToken: g.adminToken });
      const again = await postJson('groups', body);
      expect(again.status).toBe(201);
      expect(await again.json()).toEqual(g);
      expect((await pull(g.groupKey)).changes).toHaveLength(2);
    });

    it('vergebener Schluessel mit anderem Admin-Token -> 409 key_taken', async () => {
      const g = await createGroup();
      const res = await postJson('groups', groupBody({ groupKey: g.groupKey }));
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'key_taken' });
    });

    it('Schluessel oder Admin-Token nicht 32 Hex-Zeichen oder beide gleich -> 400 invalid_request', async () => {
      const k = hex32();
      for (const over of [{ groupKey: 'abc' }, { adminToken: k.toUpperCase() }, { groupKey: k, adminToken: k }, { groupKey: undefined }]) {
        const res = await postJson('groups', groupBody(over));
        expect({ over, status: res.status }).toEqual({ over, status: 400 });
      }
    });

    it('payload kommt exakt zurueck, auch leere Objekte und Listen', async () => {
      const payload = { a: {}, b: [], c: { d: {}, e: [{}] }, f: 'Grüße', g: 1.5, h: null };
      const g = await createGroup();
      await push(g.groupKey, [change({ payload }), change({ payload: {} })]);
      const p = await pull(g.groupKey);
      expect(p.changes.map((c) => c.payload)).toEqual([payload, {}]);
    });

    it('pull mit limit liefert Seiten: hasMore und seq der letzten gelieferten Aenderung', async () => {
      const g = await createGroup([change(), change(), change()]);
      const page1 = await pull(g.groupKey, 0, 2);
      expect(page1.changes).toHaveLength(2);
      expect(page1.hasMore).toBe(true);
      expect(page1.seq).toBe(page1.changes[1]!.seq);
      const page2 = await pull(g.groupKey, page1.seq, 2);
      expect(page2.changes).toHaveLength(1);
      expect(page2.hasMore).toBe(false);
      expect(page2.seq).toBe(3);
      expect((await pull(g.groupKey)).hasMore).toBe(false);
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

  describe('Spielnummer', () => {
    it('zweites Spiel mit expectedGameNumber 1 im selben Bogen -> number_taken, currentGameNumber 2', async () => {
      const g = await createGroup();
      const sheetId = uid('s');
      expect((await push(g.groupKey, [newGame(sheetId, 1)])).results[0]).toMatchObject({ status: 'applied', currentGameNumber: 1 });
      const second = await push(g.groupKey, [newGame(sheetId, 1)]);
      expect(second.results[0]).toMatchObject({ status: 'number_taken', currentGameNumber: 2, seq: null });
      expect(second.seq).toBe(g.seq + 1);
    });

    it('forceAppend true ueberspringt die Pruefung und haengt das Spiel hinten an (Position 2)', async () => {
      const g = await createGroup();
      const sheetId = uid('s');
      const first = newGame(sheetId, 1);
      await push(g.groupKey, [first]);
      const forced = newGame(sheetId, 1, { forceAppend: true });
      expect((await push(g.groupKey, [forced])).results[0]).toMatchObject({ status: 'applied', currentGameNumber: 2 });
      const games = (await pull(g.groupKey)).changes.filter((c) => c.kind === 'game');
      expect(games.map((c) => c.entityId)).toEqual([first.entityId, forced.entityId]);
    });

    it('nach Loeschen von Spiel 1 (Tombstone) verlangt ein neues Spiel expectedGameNumber 1, nicht 2', async () => {
      const g = await createGroup();
      const sheetId = uid('s');
      const first = newGame(sheetId, 1);
      await push(g.groupKey, [first]);
      await push(g.groupKey, [
        change({ kind: 'game', entityId: first.entityId, sheetId, baseVersion: 1, deleted: true, payload: null }),
      ]);
      expect((await push(g.groupKey, [newGame(sheetId, 2)])).results[0]).toMatchObject({
        status: 'number_taken',
        currentGameNumber: 1,
      });
      expect((await push(g.groupKey, [newGame(sheetId, 1)])).results[0]).toMatchObject({ status: 'applied', currentGameNumber: 1 });
    });

    it('Spiele in einem anderen Bogen zaehlen nicht mit', async () => {
      const g = await createGroup();
      await push(g.groupKey, [newGame(uid('s'), 1)]);
      expect((await push(g.groupKey, [newGame(uid('s'), 1)])).results[0]).toMatchObject({ status: 'applied', currentGameNumber: 1 });
    });

    it('wiederholter Push eines abgelehnten number_taken-Spiels mit gleicher clientChangeId liefert wieder number_taken, legt nichts an', async () => {
      const g = await createGroup();
      const sheetId = uid('s');
      await push(g.groupKey, [newGame(sheetId, 1)]);
      const rejected = newGame(sheetId, 1);
      expect((await push(g.groupKey, [rejected])).results[0]!.status).toBe('number_taken');
      expect((await push(g.groupKey, [rejected])).results[0]).toMatchObject({ status: 'number_taken', seq: null });
      expect((await pull(g.groupKey)).changes.map((c) => c.entityId)).not.toContain(rejected.entityId);
    });
  });

  describe('Admin und Zugriff', () => {
    it('DELETE ohne/mit falschem X-Admin-Token -> 403; mit richtigem -> 204; danach pull -> 410', async () => {
      const g = await createGroup([change()]);
      expect((await deleteGroup(g.groupKey)).status).toBe(403);
      expect((await deleteGroup(g.groupKey, 'f'.repeat(32))).status).toBe(403);
      expect((await deleteGroup(g.groupKey, g.groupKey)).status).toBe(403);
      const ok = await deleteGroup(g.groupKey, g.adminToken);
      expect(ok.status).toBe(204);
      const after = await api(`groups/${g.groupKey}/changes?after=0`);
      expect(after.status).toBe(410);
      expect(await after.json()).toEqual({ error: 'gone' });
    });

    it('rotate: neuer Schluessel funktioniert, alter -> 404; Daten bleiben erhalten', async () => {
      const c = change();
      const g = await createGroup([c]);
      expect((await rotateGroup(g.groupKey, 'f'.repeat(32))).status).toBe(403);
      const newKey = hex32();
      const res = await rotateGroup(g.groupKey, g.adminToken, newKey);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ groupKey: newKey });
      createdGroups.push({ groupKey: newKey, adminToken: g.adminToken });
      expect((await api(`groups/${g.groupKey}/changes?after=0`)).status).toBe(404);
      expect((await pull(newKey)).changes.map((x) => x.entityId)).toEqual([c.entityId]);
    });

    it('rotate wiederholen (verlorene Antwort) -> 200 mit demselben Schluessel; anderer neuer Schluessel -> 404', async () => {
      const g = await createGroup();
      const newKey = hex32();
      expect((await rotateGroup(g.groupKey, g.adminToken, newKey)).status).toBe(200);
      createdGroups.push({ groupKey: newKey, adminToken: g.adminToken });
      const again = await rotateGroup(g.groupKey, g.adminToken, newKey);
      expect(again.status).toBe(200);
      expect(await again.json()).toEqual({ groupKey: newKey });
      expect((await rotateGroup(g.groupKey, g.adminToken, hex32())).status).toBe(404);
      expect((await rotateGroup(g.groupKey, 'f'.repeat(32), newKey)).status).toBe(404);
      expect((await pull(newKey)).seq).toBe(0);
    });

    it('unbekannter Schluessel -> 404, Schluessel einer anderen Gruppe liefert nie fremde Daten', async () => {
      const unknown = await api(`groups/${'0'.repeat(32)}/changes?after=0`);
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).toEqual({ error: 'not_found' });
      const a = change();
      const b = change();
      const ga = await createGroup([a]);
      const gb = await createGroup([b]);
      expect((await pull(ga.groupKey)).changes.map((x) => x.entityId)).toEqual([a.entityId]);
      expect((await pull(gb.groupKey)).changes.map((x) => x.entityId)).toEqual([b.entityId]);
    });
  });

  describe('Landingpage', () => {
    const KEY = '0123456789abcdef0123456789abcdef';

    it('GET /g/<32 hex> -> 200, text/html, enthaelt den Link, Kopieren-Knopf und noindex', async () => {
      const res = await fetch(`${BASE}/g/${KEY}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type') ?? '').toMatch(/text\/html/);
      const html = await res.text();
      expect(html).toContain(`/g/${KEY}`);
      expect(html).toMatch(/Link kopieren/);
      expect(html).toMatch(/<meta name="robots" content="noindex/);
    });

    it('Knopf "Im Browser oeffnen" fuehrt zur Web-App auf GitHub Pages mit #join=<key>', async () => {
      const html = await (await fetch(`${BASE}/g/${KEY}`)).text();
      expect(html).toContain(`https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=${KEY}`);
      expect(html).toMatch(/Im Browser/);
    });

    it('GET /g/xyz -> 404', async () => {
      expect((await fetch(`${BASE}/g/xyz`)).status).toBe(404);
      expect((await fetch(`${BASE}/g/${KEY.toUpperCase()}`)).status).toBe(404);
    });

    it('die Seite enthaelt keinen Gruppennamen und keine Daten', async () => {
      const res = await postJson(
        'groups',
        groupBody({ name: 'Geheim', initial: [change({ payload: { name: 'Spielerin Zebra' } })] }),
      );
      expect(res.status).toBe(201);
      const g = (await res.json()) as CreateGroupResponse;
      createdGroups.push({ groupKey: g.groupKey, adminToken: g.adminToken });
      const html = await (await fetch(`${BASE}/g/${g.groupKey}`)).text();
      expect(html).not.toMatch(/Geheim|Zebra/);
    });
  });

  describe('CORS (Web-App auf GitHub Pages)', () => {
    const PAGES = 'https://thomasthiessenhusen.github.io';

    it('Preflight von GitHub Pages -> 204 mit CORS-Headern', async () => {
      const res = await api(`groups/${'0'.repeat(32)}/changes`, {
        method: 'OPTIONS',
        headers: {
          Origin: PAGES,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'content-type,x-admin-token',
        },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('access-control-allow-origin')).toBe(PAGES);
      expect(res.headers.get('access-control-allow-methods') ?? '').toMatch(/POST/);
      expect(res.headers.get('access-control-allow-methods') ?? '').toMatch(/DELETE/);
      expect((res.headers.get('access-control-allow-headers') ?? '').toLowerCase()).toMatch(/content-type/);
      expect((res.headers.get('access-control-allow-headers') ?? '').toLowerCase()).toMatch(/x-admin-token/);
      expect(res.headers.get('access-control-max-age')).toBe('600');
    });

    it('Antworten mit erlaubter Origin tragen Access-Control-Allow-Origin, auch Fehler', async () => {
      const created = await api('groups', {
        method: 'POST',
        headers: { Origin: PAGES, 'Content-Type': 'application/json' },
        body: JSON.stringify(groupBody({ deviceName: 'Web' })),
      });
      expect(created.status).toBe(201);
      expect(created.headers.get('access-control-allow-origin')).toBe(PAGES);
      const g = (await created.json()) as CreateGroupResponse;
      createdGroups.push({ groupKey: g.groupKey, adminToken: g.adminToken });

      const missing = await api(`groups/${'0'.repeat(32)}/changes`, { headers: { Origin: PAGES } });
      expect(missing.status).toBe(404);
      expect(missing.headers.get('access-control-allow-origin')).toBe(PAGES);
      expect(missing.headers.get('vary') ?? '').toMatch(/Origin/i);
    });

    it('fremde Origin bekommt keinen Access-Control-Allow-Origin', async () => {
      const evil = 'https://evil.example';
      const get = await api(`groups/${'0'.repeat(32)}/changes`, { headers: { Origin: evil } });
      expect(get.headers.get('access-control-allow-origin')).toBeNull();
      const pre = await api('groups', {
        method: 'OPTIONS',
        headers: { Origin: evil, 'Access-Control-Request-Method': 'POST' },
      });
      expect(pre.headers.get('access-control-allow-origin')).toBeNull();
    });
  });

  describe('Validierung und Limits', () => {
    const NO_PHP_TEXT = /Warning:|Notice:|Deprecated:|Fatal error|Parse error|<br|Stack trace/i;

    it('Body > 256 KB -> 413 payload_too_large', async () => {
      const res = await postJson('groups', { name: 'x', deviceName: 'x', initial: [], pad: 'x'.repeat(300 * 1024) });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'payload_too_large' });
    });

    it("kind 'foo' -> 400 invalid_change mit index 0", async () => {
      const g = await createGroup();
      const res = await postJson(`groups/${g.groupKey}/changes`, { changes: [{ ...change(), kind: 'foo' }] });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_change', index: 0 });
    });

    it('fehlende clientChangeId -> 400 invalid_change mit index', async () => {
      const g = await createGroup();
      const { clientChangeId: _omit, ...rest } = change();
      const res = await postJson(`groups/${g.groupKey}/changes`, { changes: [change(), rest] });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_change', index: 1 });
    });

    it('IDs nur aus [A-Za-z0-9_-] bis 64 Zeichen, payload nur als Objekt, deviceName bis 40 Zeichen', async () => {
      const g = await createGroup();
      const bad: Partial<ChangeInput>[] = [
        { entityId: 'a b' },
        { entityId: 'x'.repeat(65) },
        { clientChangeId: '<script>' },
        { payload: [1, 2] },
        { payload: 'text' },
        { deviceName: 'd'.repeat(41) },
      ];
      for (const over of bad) {
        const res = await postJson(`groups/${g.groupKey}/changes`, { changes: [change(over)] });
        expect({ over, status: res.status }).toEqual({ over, status: 400 });
      }
      expect((await push(g.groupKey, [change({ payload: {} })])).results[0]!.status).toBe('applied');
    });

    it('Antwort enthaelt bei Fehlern nie PHP-Text (Warning, Fatal error)', async () => {
      const g = await createGroup();
      const k = g.groupKey;
      const requests: Promise<Response>[] = [
        api('groups', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{kaputt' }),
        api('groups', { method: 'POST', body: '' }),
        postJson('groups', { name: 42, deviceName: [], initial: 'x' }),
        postJson('groups', [1, 2, 3]),
        postJson(`groups/${k}/changes`, { changes: 'x' }),
        postJson(`groups/${k}/changes`, { changes: [null, 1] }),
        postJson(`groups/${k}/changes`, { changes: [{ ...change(), baseVersion: '1' }] }),
        api(`groups/${k}/changes?after=abc`),
        api(`groups/${k}/changes?after[]=1`),
        api(`groups/${k}`, { method: 'PUT' }),
      ];
      for (const res of await Promise.all(requests)) {
        const text = await res.text();
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        expect(text).not.toMatch(NO_PHP_TEXT);
        expect(JSON.parse(text)).toHaveProperty('error');
      }
    });

    it('payload ueber 16 KB -> 413 limit_exceeded mit index', async () => {
      const g = await createGroup();
      const res = await postJson(`groups/${g.groupKey}/changes`, {
        changes: [change(), change({ payload: { blob: 'x'.repeat(17 * 1024) } })],
      });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'limit_exceeded', index: 1 });
      expect((await pull(g.groupKey)).changes).toHaveLength(0);
    });

    it('mehr als 20 Aenderungen in einem Request -> 413 limit_exceeded', async () => {
      const g = await createGroup();
      const res = await postJson(`groups/${g.groupKey}/changes`, { changes: Array.from({ length: 21 }, () => change()) });
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({ error: 'limit_exceeded' });
    });

    it('51. Bogen -> 413 limit_exceeded, nichts davon gespeichert', async () => {
      const g = await createGroup();
      const sheet = (): ChangeInput => change({ kind: 'sheet', payload: { name: 'Bogen' } });
      for (const n of [20, 20, 10]) {
        const r = await push(g.groupKey, Array.from({ length: n }, sheet));
        expect(r.results.every((x) => x.status === 'applied')).toBe(true);
      }
      const res = await postJson(`groups/${g.groupKey}/changes`, { changes: [change(), sheet()] });
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'limit_exceeded', index: 1 });
      expect((await pull(g.groupKey)).changes).toHaveLength(50);
    }, 30000);

    it('Spiel-Limit gilt auch beim Wiederherstellen eines geloeschten Spiels (101. lebendes Spiel -> 413)', async () => {
      const g = await createGroup();
      const sheetId = uid('s');
      const games: ChangeInput[] = [];
      for (let batch = 0; batch < 5; batch++) {
        const chunk = Array.from({ length: 20 }, (_, i) => newGame(sheetId, batch * 20 + i + 1));
        games.push(...chunk);
        const r = await push(g.groupKey, chunk);
        expect(r.results.every((x) => x.status === 'applied')).toBe(true);
      }
      const first = games[0]!;
      await push(g.groupKey, [change({ kind: 'game', entityId: first.entityId, sheetId, baseVersion: 1, deleted: true, payload: null })]);
      expect((await push(g.groupKey, [newGame(sheetId, 100)])).results[0]!.status).toBe('applied');
      const revive = await postJson(`groups/${g.groupKey}/changes`, {
        changes: [change({ kind: 'game', entityId: first.entityId, sheetId, baseVersion: 2, payload: { points: 1 } })],
      });
      expect(revive.status).toBe(413);
      expect(await revive.json()).toEqual({ error: 'limit_exceeded', index: 0 });
    }, 60000);

    const LOAD_MS = Number(process.env.SYNC_LOAD_MS ?? 5 * 60 * 1000);
    (process.env.SYNC_TEST_LOAD === '1' ? it : it.skip)(
      'Last: 5 Clients pollen 5 Minuten alle 3 s (jede 10. Anfrage ein Push), Fehlerrate <= 1 %',
      async () => {
        const g = await createGroup([change()]);
        const end = Date.now() + LOAD_MS;
        const latencies: number[] = [];
        const failures: Record<string, number> = {};
        const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));

        const client = async (i: number): Promise<void> => {
          await sleep(i * 600); // Clients versetzt starten wie echte Handys
          let after = 0;
          for (let n = 0; Date.now() < end; n++) {
            const t0 = Date.now();
            try {
              const isPush = n % 10 === 9;
              const res = isPush
                ? await postJson(`groups/${g.groupKey}/changes`, { changes: [change({ deviceName: `Last ${i}` })] })
                : await api(`groups/${g.groupKey}/changes?after=${after}`);
              if (!res.ok) {
                failures[String(res.status)] = (failures[String(res.status)] ?? 0) + 1;
                await res.text();
              } else if (isPush) {
                await res.text();
              } else {
                after = ((await res.json()) as PullResponse).seq;
              }
            } catch (e) {
              const name = e instanceof Error ? e.name : 'error';
              failures[name] = (failures[name] ?? 0) + 1;
            }
            const ms = Date.now() - t0;
            latencies.push(ms);
            await sleep(3000 - ms);
          }
        };
        await Promise.all(Array.from({ length: 5 }, (_, i) => client(i)));

        const sorted = [...latencies].sort((a, b) => a - b);
        const pct = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
        const errors = Object.values(failures).reduce((s, x) => s + x, 0);
        const stats = {
          requests: sorted.length,
          errors,
          errorRate: Number(((errors / sorted.length) * 100).toFixed(2)),
          failures,
          p50ms: pct(50),
          p95ms: pct(95),
          maxMs: sorted[sorted.length - 1],
          durationS: LOAD_MS / 1000,
        };
        // Zeile fuer die Auswertung im Workflow-Log (grep LOADTEST)
        console.log(`LOADTEST ${JSON.stringify(stats)}`);
        expect(sorted.length).toBeGreaterThan(0);
        expect(errors / sorted.length).toBeLessThanOrEqual(0.01);
      },
      LOAD_MS + 120000,
    );

    (process.env.SYNC_TEST_RATELIMIT === '1' ? it : it.skip)(
      '310 Anfragen in einer Minute von einer IP -> mindestens eine 429 rate_limited',
      async () => {
        const statuses: number[] = [];
        for (let batch = 0; batch < 31; batch++) {
          const res = await Promise.all(Array.from({ length: 10 }, () => api(`groups/${'0'.repeat(32)}/changes`)));
          statuses.push(...res.map((r) => r.status));
        }
        expect(statuses).toContain(429);
      },
      90000,
    );
  });
});
