import type {
  ChangeInput,
  ChangeRecord,
  CreateGroupRequest,
  CreateGroupResponse,
  PullResponse,
  PushResponse,
} from './syncApiTypes';

export const SYNC_BASE_URL = 'https://mein-naechster-urlaub.de';

const TIMEOUT_MS = 15000;

/** Server hat mit einem HTTP-Fehlerstatus und JSON `{ error, index? }` geantwortet. */
export class SyncHttpError extends Error {
  status: number;
  error: string;
  index: number | null;
  retryAfterS: number | null;

  constructor(status: number, error: string, index: number | null, retryAfterS: number | null) {
    super(`Sync-Fehler ${status}: ${error}`);
    this.name = 'SyncHttpError';
    this.status = status;
    this.error = error;
    this.index = index;
    this.retryAfterS = retryAfterS;
  }
}

/** Server nicht erreichbar: fetch wirft, Zeitlimit (15 s) oder Antwort ist kein JSON. */
export class SyncOfflineError extends Error {
  constructor(message = 'Server nicht erreichbar') {
    super(message);
    this.name = 'SyncOfflineError';
  }
}

export interface SyncApi {
  createGroup(req: CreateGroupRequest): Promise<CreateGroupResponse>;
  push(key: string, changes: ChangeInput[]): Promise<PushResponse>;
  pullAll(key: string, after: number): Promise<{ seq: number; changes: ChangeRecord[] }>;
  rotate(key: string, adminToken: string, newKey: string): Promise<void>;
  deleteGroup(key: string, adminToken: string): Promise<void>;
}

export function createSyncApi(
  fetchImpl: typeof fetch = fetch,
  baseUrl: string = SYNC_BASE_URL,
): SyncApi {
  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res: Response;
    let text: string;
    try {
      const h: Record<string, string> = { Accept: 'application/json', ...headers };
      if (body !== undefined) h['Content-Type'] = 'application/json';
      res = await fetchImpl(`${baseUrl}/api/v1${path}`, {
        method,
        headers: h,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      text = await res.text();
    } catch {
      throw new SyncOfflineError();
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 204) return undefined;

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new SyncOfflineError('Antwort ist kein JSON');
    }

    if (!res.ok) {
      const obj = (json ?? {}) as { error?: unknown; index?: unknown };
      const retry = Number(res.headers.get('Retry-After'));
      throw new SyncHttpError(
        res.status,
        typeof obj.error === 'string' ? obj.error : 'unknown',
        typeof obj.index === 'number' ? obj.index : null,
        res.headers.get('Retry-After') !== null && Number.isFinite(retry) ? retry : null,
      );
    }
    return json as T;
  }

  const enc = encodeURIComponent;

  return {
    async createGroup(req) {
      return (await request<CreateGroupResponse>('POST', '/groups', req)) as CreateGroupResponse;
    },
    async push(key, changes) {
      return (await request<PushResponse>('POST', `/groups/${enc(key)}/changes`, {
        changes,
      })) as PushResponse;
    },
    async pullAll(key, after) {
      const all: ChangeRecord[] = [];
      let cursor = after;
      for (;;) {
        const page = (await request<PullResponse>(
          'GET',
          `/groups/${enc(key)}/changes?after=${cursor}`,
        )) as PullResponse;
        all.push(...page.changes);
        if (!page.hasMore) return { seq: page.seq, changes: all };
        // Schutz gegen eine Endlosschleife, falls der Server hasMore ohne Fortschritt liefert.
        if (!(page.seq > cursor)) {
          throw new Error(
            `Server liefert hasMore ohne Fortschritt (seq ${page.seq}, after ${cursor})`,
          );
        }
        cursor = page.seq;
      }
    },
    async rotate(key, adminToken, newKey) {
      await request('POST', `/groups/${enc(key)}/rotate`, { groupKey: newKey }, {
        'X-Admin-Token': adminToken,
      });
    },
    async deleteGroup(key, adminToken) {
      await request('DELETE', `/groups/${enc(key)}`, undefined, { 'X-Admin-Token': adminToken });
    },
  };
}
