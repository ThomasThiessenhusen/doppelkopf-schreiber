import { repositories } from '@/application/stores/repositories';
import {
  applyRemote,
  type LocalView,
  type Notice,
  type PlayerQuestion,
  type RemoteResult,
} from '@/application/sync/applyRemote';
import { applyPushResults, nextBatch } from '@/application/sync/outbox';
import { SyncHttpError, SyncOfflineError, type SyncApi } from '@/data/sync/syncApi';
import type { ChangeRecord } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';

export type RunResult =
  | { kind: 'ok'; notices: Notice[]; question: PlayerQuestion | null; decisions: OutboxEntry[] }
  | { kind: 'offline' }
  | { kind: 'retryAfter'; seconds: number }
  | { kind: 'unshared'; reason: 'not_found' | 'gone' };

/** Geraetename fuer ausgehende Aenderungen (Server verlangt einen nicht leeren Namen). */
export async function currentDeviceName(): Promise<string> {
  const name = (await repositories.settings().load()).displayName;
  return name === null || name.trim() === '' ? 'Unbekannt' : name;
}

/** Sicherung gegen eine Endlosschleife, falls der Server Ergebnisse auslaesst. */
const MAX_PUSH_ROUNDS = 1000;

/**
 * Ein Abgleich-Durchgang einer geteilten Gruppe: Ausgang senden (Pakete, bis nichts Sendbares mehr
 * uebrig ist), dann lesen und anwenden. Empfangenes wird ueber die inneren Repositories gespeichert
 * (keine Erfassung als neue lokale Aenderung). Bei offener Spielerfrage wird nicht gelesen.
 */
export async function runSync(groupId: string, api: SyncApi): Promise<RunResult> {
  const sync = repositories.syncState();
  const loaded = await sync.loadGroup(groupId);
  if (loaded === null || loaded.status === 'unshared') {
    return { kind: 'unshared', reason: 'not_found' };
  }
  let state: SharedGroupState = loaded;

  try {
    state = await pushOutbox(state, api);

    const notices: Notice[] = [];
    if (state.pausedRecords.length > 0) {
      // Angehaltene Eintraege zuerst; bleibt die Frage offen, wird nicht weiter gelesen.
      const r = await applyAndSave(state, []);
      state = r.state;
      notices.push(...r.notices);
      if (r.question !== null) return ok(groupId, notices, r.question);
    }

    const pulled = await api.pullAll(state.groupKey, state.lastSeq);
    const r = await applyAndSave(state, pulled.changes);
    notices.push(...r.notices);
    return ok(groupId, notices, r.question);
  } catch (e) {
    if (e instanceof SyncOfflineError) return { kind: 'offline' };
    if (!(e instanceof SyncHttpError)) throw e;
    if (e.status === 404 || e.status === 410) {
      const fresh = (await sync.loadGroup(groupId)) ?? state;
      await sync.saveGroup({ ...fresh, status: 'unshared' });
      return { kind: 'unshared', reason: e.status === 404 ? 'not_found' : 'gone' };
    }
    if (e.status === 429) return { kind: 'retryAfter', seconds: e.retryAfterS ?? 60 };
    // Sonstige Server-Fehler: wie nicht erreichbar behandeln (Backoff, lokal weiter eintragen).
    return { kind: 'offline' };
  }
}

async function ok(
  groupId: string,
  notices: Notice[],
  question: PlayerQuestion | null,
): Promise<RunResult> {
  const outbox = await repositories.syncState().loadOutbox(groupId);
  return { kind: 'ok', notices, question, decisions: outbox.filter((e) => e.decision !== null) };
}

async function pushOutbox(start: SharedGroupState, api: SyncApi): Promise<SharedGroupState> {
  const sync = repositories.syncState();
  const deviceName = await currentDeviceName();
  let state = start;
  for (let round = 0; round < MAX_PUSH_ROUNDS; round++) {
    const batch = nextBatch(await sync.loadOutbox(state.groupId));
    if (batch.length === 0) break;
    const res = await api.push(
      state.groupKey,
      batch.map((e) =>
        e.change.deviceName.trim() === '' ? { ...e.change, deviceName } : e.change,
      ),
    );
    // Ruling 7: wartende Eintraege frisch lesen, auch die waehrend der Anfrage erfassten.
    const sent = new Set(batch.map((e) => e.id));
    const queued = (await sync.loadOutbox(state.groupId)).filter((e) => !sent.has(e.id));
    const out = applyPushResults(state, batch, res, queued);
    for (const u of out.update) await sync.saveOutboxEntry(u);
    for (const id of out.remove) await sync.deleteOutboxEntry(id);
    state = out.state;
    await sync.saveGroup(state);
    if (out.remove.length === 0 && out.update.length === 0) break;
  }
  return state;
}

/** Lokale Sicht fuer den Eingang (Ruling 14: offene Spiele = nicht in gameOrder, lokale Reihenfolge). */
export async function loadLocalView(state: SharedGroupState): Promise<LocalView> {
  const all = await repositories.rawGameSheet().loadAll();
  const sheets = new Map<string, GameSheet>(all.map((s) => [s.id, s]));
  const pendingGames = new Map<string, readonly Game[]>();
  for (const s of all) {
    if (s.groupId !== state.groupId) continue;
    const order = new Set(Object.hasOwn(state.gameOrder, s.id) ? state.gameOrder[s.id] : []);
    const pending = [...allGames(s)].filter((g) => !order.has(g.id));
    if (pending.length > 0) pendingGames.set(s.id, pending);
  }
  return {
    sheets,
    players: await repositories.player().loadAll(),
    pendingGames,
    group: await repositories.rawSheetGroup().load(state.groupId),
  };
}

async function applyAndSave(
  state: SharedGroupState,
  records: ChangeRecord[],
): Promise<RemoteResult> {
  const r = applyRemote(state, records, await loadLocalView(state));
  for (const p of [...r.playersToCreate, ...r.playersToUpdate]) await repositories.player().save(p);
  for (const s of r.sheetsToSave) await repositories.rawGameSheet().save(s);
  for (const id of r.sheetsToDelete) await repositories.rawGameSheet().delete(id);
  if (r.group !== null) await repositories.rawSheetGroup().save(r.group);
  await repositories.syncState().saveGroup(r.state);
  return r;
}
