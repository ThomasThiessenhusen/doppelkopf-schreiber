import { createSyncApi, SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeFetch(responses: (Response | Error)[]): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetchImpl = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = queue.shift();
    if (!next) throw new Error('keine Antwort vorbereitet');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const BASE = 'https://example.test';

describe('syncApi', () => {
  it('pullAll folgt hasMore ueber zwei Seiten und liefert seq der letzten Seite', async () => {
    const rec = (seq: number) => ({
      seq, kind: 'game', entityId: `e${seq}`, sheetId: 's', version: 1,
      deleted: false, payload: {}, deviceName: 'd', at: '2026-01-01T00:00:00Z',
    });
    const { fetchImpl, calls } = makeFetch([
      jsonResponse(200, { seq: 1, changes: [rec(1)], hasMore: true }),
      jsonResponse(200, { seq: 2, changes: [rec(2)], hasMore: false }),
    ]);
    const api = createSyncApi(fetchImpl, BASE);
    const res = await api.pullAll('abc', 0);
    expect(res.seq).toBe(2);
    expect(res.changes.map((c) => c.seq)).toEqual([1, 2]);
    expect(calls[0]!.url).toBe(`${BASE}/api/v1/groups/abc/changes?after=0`);
    expect(calls[1]!.url).toBe(`${BASE}/api/v1/groups/abc/changes?after=1`);
  });

  it('pullAll wirft, wenn hasMore ohne Fortschritt geliefert wird (keine Endlosschleife)', async () => {
    const { fetchImpl, calls } = makeFetch([
      jsonResponse(200, { seq: 5, changes: [], hasMore: true }),
      jsonResponse(200, { seq: 5, changes: [], hasMore: true }),
      jsonResponse(200, { seq: 5, changes: [], hasMore: false }),
    ]);
    const api = createSyncApi(fetchImpl, BASE);
    await expect(api.pullAll('abc', 5)).rejects.toThrow('ohne Fortschritt');
    expect(calls).toHaveLength(1);
  });

  it('404 -> SyncHttpError status 404 error not_found', async () => {
    const { fetchImpl } = makeFetch([jsonResponse(404, { error: 'not_found' })]);
    const api = createSyncApi(fetchImpl, BASE);
    const err = (await api.pullAll('abc', 0).catch((e) => e)) as SyncHttpError;
    expect(err).toBeInstanceOf(SyncHttpError);
    expect(err.status).toBe(404);
    expect(err.error).toBe('not_found');
    expect(err.index).toBeNull();
    expect(err.retryAfterS).toBeNull();
  });

  it('429 mit Retry-After 60 -> retryAfterS 60', async () => {
    const { fetchImpl } = makeFetch([
      jsonResponse(429, { error: 'rate_limited' }, { 'Retry-After': '60' }),
    ]);
    const api = createSyncApi(fetchImpl, BASE);
    const err = (await api.push('abc', []).catch((e) => e)) as SyncHttpError;
    expect(err).toBeInstanceOf(SyncHttpError);
    expect(err.retryAfterS).toBe(60);
  });

  it('fetch wirft TypeError -> SyncOfflineError', async () => {
    const { fetchImpl } = makeFetch([new TypeError('Network request failed')]);
    const api = createSyncApi(fetchImpl, BASE);
    await expect(api.pullAll('abc', 0)).rejects.toBeInstanceOf(SyncOfflineError);
  });

  it('HTML statt JSON -> SyncOfflineError', async () => {
    const { fetchImpl } = makeFetch([new Response('<html>Wartung</html>', { status: 200 })]);
    const api = createSyncApi(fetchImpl, BASE);
    await expect(api.pullAll('abc', 0)).rejects.toBeInstanceOf(SyncOfflineError);
  });

  it('deleteGroup sendet X-Admin-Token und akzeptiert 204', async () => {
    const { fetchImpl, calls } = makeFetch([new Response(null, { status: 204 })]);
    const api = createSyncApi(fetchImpl, BASE);
    await expect(api.deleteGroup('abc', 'tok')).resolves.toBeUndefined();
    expect(calls[0]!.init?.method).toBe('DELETE');
    expect((calls[0]!.init?.headers as Record<string, string>)['X-Admin-Token']).toBe('tok');
  });

  it('rotate sendet Token und neuen Schluessel', async () => {
    const { fetchImpl, calls } = makeFetch([jsonResponse(200, { groupKey: 'new' })]);
    const api = createSyncApi(fetchImpl, BASE);
    await api.rotate('abc', 'tok', 'new');
    expect(calls[0]!.url).toBe(`${BASE}/api/v1/groups/abc/rotate`);
    expect(calls[0]!.init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ groupKey: 'new' });
  });

  it('createGroup und push senden POST mit JSON-Body', async () => {
    const { fetchImpl, calls } = makeFetch([
      jsonResponse(201, { groupKey: 'k', adminToken: 't', seq: 3 }),
      jsonResponse(200, { seq: 4, results: [] }),
    ]);
    const api = createSyncApi(fetchImpl, BASE);
    const created = await api.createGroup({
      groupKey: 'k', adminToken: 't', name: 'G', deviceName: 'd', initial: [],
    });
    expect(created.seq).toBe(3);
    expect(calls[0]!.url).toBe(`${BASE}/api/v1/groups`);
    const pushed = await api.push('k', []);
    expect(pushed.seq).toBe(4);
    expect(calls[1]!.url).toBe(`${BASE}/api/v1/groups/k/changes`);
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ changes: [] });
  });

  it('Zeitlimit 15 s -> SyncOfflineError', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = ((_url: unknown, init?: RequestInit) =>
        new Promise((_res, rej) => {
          init?.signal?.addEventListener('abort', () => rej(new Error('aborted')));
        })) as unknown as typeof fetch;
      const api = createSyncApi(fetchImpl, BASE);
      const p = api.pullAll('abc', 0);
      const assertion = expect(p).rejects.toBeInstanceOf(SyncOfflineError);
      await jest.advanceTimersByTimeAsync(15000);
      await assertion;
    } finally {
      jest.useRealTimers();
    }
  });
});
