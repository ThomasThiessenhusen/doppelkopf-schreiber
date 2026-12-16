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
import type { ChangeRecord, PushResponse } from '@/data/sync/syncApiTypes';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import type { Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';

export type RunResult =
  | {
      kind: 'ok';
      notices: Notice[];
      question: PlayerQuestion | null;
      decisions: OutboxEntry[];
      /** Vom Durchgang gespeicherte oder geloeschte Boegen (Ruling 16 b). */
      changedSheetIds: string[];
      /** Push-Runden-Grenze erreicht, Sendbares steht noch aus: sofort weiterer Durchgang. */
      more: boolean;
    }
  | { kind: 'offline' }
  | { kind: 'retryAfter'; seconds: number }
  | { kind: 'unshared'; reason: 'not_found' | 'gone' };

/** Geraetename fuer ausgehende Aenderungen (Server verlangt einen nicht leeren Namen). */
export async function currentDeviceName(): Promise<string> {
  const name = (await repositories.settings().load()).displayName;
  return name === null || name.trim() === '' ? 'Unbekannt' : name;
}

/**
 * Push-Runden je Durchgang (Ruling 32 (5)): der Durchgang haelt den Gruppen-Lock, die Erfassung
 * wartet darauf. Danach gibt er den Lock frei und meldet `more`; der Store setzt sofort fort.
 */
export const MAX_PUSH_ROUNDS = 5;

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
  // Ruling 18: Teilen noch nicht abgeschlossen -> weder senden noch lesen (kein falsches 404).
  if (!loaded.serverCreated) return ok(groupId, [], null, [], false);
  let state: SharedGroupState = loaded;

  try {
    // Ruling 28 (a): eine unterbrochene Schluesselerneuerung zuerst abschliessen (Server idempotent).
    if (state.pendingKey !== null && state.adminToken !== null) {
      await api.rotate(state.groupKey, state.adminToken, state.pendingKey);
      state = { ...state, groupKey: state.pendingKey, pendingKey: null };
      await sync.saveGroup(state);
    }
    const pushed = await pushOutbox(state, api);
    state = pushed.state;
    if (!state.uploadComplete && (await sync.loadOutbox(groupId)).length === 0) {
      // Ruling 18: Hochladen nach dem Teilen abgeschlossen, sobald der Ausgang leer ist.
      state = { ...state, uploadComplete: true };
      await sync.saveGroup(state);
    }

    const notices: Notice[] = [...pushed.notices];
    const changed: string[] = [];
    if (state.pausedRecords.length > 0) {
      // Angehaltene Eintraege zuerst; bleibt die Frage offen, wird nicht weiter gelesen.
      const r = await applyAndSave(state, []);
      state = r.state;
      notices.push(...r.notices);
      changed.push(...changedSheets(r));
      if (r.question !== null) return ok(groupId, notices, r.question, changed, pushed.more);
    }

    const pulled = await api.pullAll(state.groupKey, state.lastSeq);
    const r = await applyAndSave(state, pulled.changes);
    notices.push(...r.notices);
    changed.push(...changedSheets(r));
    return ok(groupId, notices, r.question, changed, pushed.more);
  } catch (e) {
    if (e instanceof SyncOfflineError) return { kind: 'offline' };
    if (!(e instanceof SyncHttpError)) throw e;
    // Ruling 28 (a): solange ein neuer Schluessel aussteht, ist 404 kein "nicht mehr geteilt".
    if (e.status === 404 && state.pendingKey !== null) return { kind: 'offline' };
    if (e.status === 404 || e.status === 410) {
      const fresh = (await sync.loadGroup(groupId)) ?? state;
      await sync.saveGroup({ ...fresh, status: 'unshared' });
      return { kind: 'unshared', reason: e.status === 404 ? 'not_found' : 'gone' };
    }
    if (e.status === 429) return { kind: 'retryAfter', seconds: e.retryAfterS ?? 60 };
    // Sonstige Server-Fehler beim Lesen: wie nicht erreichbar (Backoff, lokal weiter eintragen).
    return { kind: 'offline' };
  }
}

function changedSheets(r: RemoteResult): string[] {
  return [...r.sheetsToSave.map((s) => s.id), ...r.sheetsToDelete];
}

async function ok(
  groupId: string,
  notices: Notice[],
  question: PlayerQuestion | null,
  changed: string[],
  more: boolean,
): Promise<RunResult> {
  const outbox = await repositories.syncState().loadOutbox(groupId);
  return {
    kind: 'ok',
    notices,
    question,
    decisions: outbox.filter((e) => e.decision !== null),
    changedSheetIds: [...new Set(changed)],
    more,
  };
}

/**
 * Sendet den Ausgang in Paketen. 400/413 mit `index`: der Server hat das ganze Paket verworfen;
 * der genannte Eintrag bekommt die Entscheidung `rejected`, die uebrigen gehen erneut raus
 * (Ruling 15). Andere HTTP-Fehler (ausser 404/410/429) beenden nur das Senden dieses Durchgangs,
 * gelesen wird trotzdem. Offline, 404, 410 und 429 werden an den Aufrufer weitergereicht.
 */
async function pushOutbox(
  start: SharedGroupState,
  api: SyncApi,
): Promise<{ state: SharedGroupState; notices: Notice[]; more: boolean }> {
  const sync = repositories.syncState();
  const deviceName = await currentDeviceName();
  const notices: Notice[] = [];
  let state = start;
  for (let round = 0; ; round++) {
    const batch = nextBatch(await sync.loadOutbox(state.groupId));
    if (batch.length === 0) break;
    if (round === MAX_PUSH_ROUNDS) return { state, notices, more: true };
    let res: PushResponse;
    try {
      res = await api.push(
        state.groupKey,
        batch.map((e) =>
          e.change.deviceName.trim() === '' ? { ...e.change, deviceName } : e.change,
        ),
      );
    } catch (e) {
      if (!(e instanceof SyncHttpError) || [404, 410, 429].includes(e.status)) throw e;
      const bad = e.index === null ? undefined : batch[e.index];
      if ((e.status === 400 || e.status === 413) && bad !== undefined) {
        await sync.saveOutboxEntry({ ...bad, decision: { kind: 'rejected', error: e.error } });
        notices.push({
          kind: 'changeRejected',
          text: `${bad.change.kind} ${bad.change.entityId}: ${e.error}`,
        });
        continue;
      }
      break;
    }
    // Ruling 7: wartende Eintraege frisch lesen, auch die waehrend der Anfrage erfassten.
    const sent = new Set(batch.map((e) => e.id));
    const queued = (await sync.loadOutbox(state.groupId)).filter((e) => !sent.has(e.id));
    const out = applyPushResults(state, batch, res, queued);
    // Ruling 15 (b): zuerst den State (versions, gameOrder), dann den Ausgang aendern. Bricht es
    // dazwischen ab, wird der Eintrag erneut gesendet und als duplicate bestaetigt.
    state = out.state;
    await sync.saveGroup(state);
    for (const u of out.update) await sync.saveOutboxEntry(u);
    for (const id of out.remove) await sync.deleteOutboxEntry(id);
    if (out.remove.length === 0 && out.update.length === 0) break;
  }
  return { state, notices, more: false };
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
