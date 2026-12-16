import type { SheetOp } from '@/application/sync/captureChanges';
import { gameToPayload, sheetToPayload, type IdMap } from '@/application/sync/payloads';
import { newId } from '@/core/id';
import type { ChangeInput, ChangeResult, PushResponse } from '@/data/sync/syncApiTypes';
import type { EntityKey, OutboxEntry, SharedGroupState } from '@/data/sync/syncState';

/** Hoechstzahl Eintraege je Push. */
export const MAX_BATCH = 20;

export interface OpsContext {
  deviceName: string;
  nextSeqNo: number;
  /** Anzahl Spiele des Bogens inkl. des gerade hinzugefuegten. */
  localGameCount: (sheetId: string) => number;
  toGroup: IdMap;
  /** Aktueller Ausgang der Gruppe (fuer die Verkettung mit noch unbestaetigten Eintraegen). */
  pending: readonly OutboxEntry[];
}

/**
 * Uebersetzt Bogen-Operationen in Ausgangseintraege. PayloadTooLargeError und UnknownPlayerError
 * werden nicht gefangen: der Aufrufer lehnt das lokale Speichern ab (Ruling 4).
 */
export function opsToEntries(
  state: SharedGroupState,
  ops: SheetOp[],
  ctx: OpsContext,
): OutboxEntry[] {
  const version = (key: EntityKey): number => state.versions[key] ?? 0;
  const entries: OutboxEntry[] = [];
  // Letzter Eintrag je Entitaet (Ausgang + bisher erzeugte): Folge-Aenderungen warten darauf.
  const lastByKey = new Map<string, OutboxEntry>();
  for (const p of [...ctx.pending].sort((a, b) => a.seqNo - b.seqNo)) {
    lastByKey.set(`${p.change.kind}:${p.change.entityId}`, p);
  }

  for (const op of ops) {
    let change: ChangeInput;
    const base = { clientChangeId: newId(), deviceName: ctx.deviceName, forceAppend: false };
    switch (op.kind) {
      case 'sheetUpsert':
        change = {
          ...base,
          kind: 'sheet',
          entityId: op.sheet.id,
          sheetId: null,
          baseVersion: version(`sheet:${op.sheet.id}`),
          expectedGameNumber: null,
          deleted: false,
          payload: sheetToPayload(op.sheet, ctx.toGroup),
        };
        break;
      case 'sheetDelete':
        change = {
          ...base,
          kind: 'sheet',
          entityId: op.sheetId,
          sheetId: null,
          baseVersion: version(`sheet:${op.sheetId}`),
          expectedGameNumber: null,
          deleted: true,
          payload: null,
        };
        break;
      case 'gameAdd':
        change = {
          ...base,
          kind: 'game',
          entityId: op.game.id,
          sheetId: op.sheetId,
          baseVersion: 0,
          expectedGameNumber: ctx.localGameCount(op.sheetId),
          deleted: false,
          payload: gameToPayload(op.game, ctx.toGroup),
        };
        break;
      case 'gameUpdate':
        change = {
          ...base,
          kind: 'game',
          entityId: op.game.id,
          sheetId: op.sheetId,
          baseVersion: version(`game:${op.game.id}`),
          expectedGameNumber: null,
          deleted: false,
          payload: gameToPayload(op.game, ctx.toGroup),
        };
        break;
      case 'gameDelete':
        change = {
          ...base,
          kind: 'game',
          entityId: op.gameId,
          sheetId: op.sheetId,
          baseVersion: version(`game:${op.gameId}`),
          expectedGameNumber: null,
          deleted: true,
          payload: null,
        };
        break;
    }
    const key = `${change.kind}:${change.entityId}`;
    const prev = lastByKey.get(key);
    // baseVersion ist bei verketteten Eintraegen nur Platzhalter, bis der Vorgaenger bestaetigt ist.
    if (prev !== undefined) change = { ...change, baseVersion: 0 };
    const entry: OutboxEntry = {
      id: change.clientChangeId,
      groupId: state.groupId,
      seqNo: ctx.nextSeqNo + entries.length,
      change,
      decision: null,
      chainedTo: prev?.id ?? null,
    };
    lastByKey.set(key, entry);
    entries.push(entry);
  }
  return entries;
}

function isGameAdd(e: OutboxEntry): boolean {
  const c = e.change;
  return (
    c.kind === 'game' &&
    !c.deleted &&
    c.baseVersion === 0 &&
    c.expectedGameNumber !== null &&
    e.chainedTo === null
  );
}

/**
 * Naechstes Paket (hoechstens 20, seqNo-Reihenfolge). Ausgelassen werden: Eintraege mit Entscheidung,
 * Eintraege, deren Vorgaenger noch im Ausgang liegt, und alle neuen Spiele eines Bogens ausser dem
 * ersten (der Server vergibt Nummern in Paketreihenfolge ohne bei number_taken anzuhalten). Hat das
 * erste neue Spiel eines Bogens eine Entscheidung, sind alle weiteren gesperrt. Je Entitaet
 * hoechstens ein Eintrag.
 */
export function nextBatch(entries: readonly OutboxEntry[]): OutboxEntry[] {
  const sorted = [...entries].sort((a, b) => a.seqNo - b.seqNo);
  const ids = new Set(sorted.map((e) => e.id));
  const seenSheets = new Set<string | null>();
  const seenKeys = new Set<string>();
  const batch: OutboxEntry[] = [];
  for (const e of sorted) {
    if (isGameAdd(e)) {
      const first = !seenSheets.has(e.change.sheetId);
      seenSheets.add(e.change.sheetId);
      if (!first) continue;
    }
    if (e.decision !== null) continue;
    if (e.chainedTo !== null && ids.has(e.chainedTo)) continue;
    const key = `${e.change.kind}:${e.change.entityId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    if (batch.length < MAX_BATCH) batch.push(e);
  }
  return batch;
}

function withNewId(e: OutboxEntry, changeOver: Partial<ChangeInput>): OutboxEntry {
  const id = newId();
  return {
    ...e,
    id,
    change: { ...e.change, ...changeOver, clientChangeId: id },
    decision: null,
  };
}

/**
 * Verarbeitet die Antwort auf ein Paket. `queued` = Eintraege, die nicht gesendet wurden: Folge-Eintraege
 * eines bestaetigten Eintrags bekommen dessen Version als baseVersion und werden frei.
 */
export function applyPushResults(
  state: SharedGroupState,
  sent: OutboxEntry[],
  res: PushResponse,
  queued: readonly OutboxEntry[],
): { state: SharedGroupState; remove: string[]; update: OutboxEntry[] } {
  const versions = { ...state.versions };
  const gameOrder: Record<string, string[]> = { ...state.gameOrder };
  const remove: string[] = [];
  const update: OutboxEntry[] = [];
  const replaced = new Map<string, string>();
  const resendByEntity = new Map<string, OutboxEntry>();
  const byId = new Map<string, ChangeResult>(res.results.map((r) => [r.clientChangeId, r]));

  for (const e of sent) {
    const r = byId.get(e.id);
    if (r === undefined) continue;
    const c = e.change;
    const key: EntityKey = `${c.kind}:${c.entityId}`;

    if (r.status === 'applied' || r.status === 'duplicate') {
      remove.push(e.id);
      if (r.version !== null) {
        versions[key] = Math.max(versions[key] ?? 0, r.version);
        for (const q of queued) {
          if (q.chainedTo === e.id) {
            // Nur dieselbe Entitaet erbt die Version; andere (z. B. Tombstone nach Updates) warten nur.
            const same = q.change.kind === c.kind && q.change.entityId === c.entityId;
            update.push({
              ...q,
              chainedTo: null,
              change: same ? { ...q.change, baseVersion: r.version } : q.change,
            });
          }
        }
      }
      // Ruling 32 (3): ein eigenes neues Spiel kommt erst mit seinem Echo beim Lesen in gameOrder,
      // an der Stelle, die der Server vergeben hat (bis dahin offen, Ruling 14).
      if (c.kind === 'game' && c.sheetId !== null && c.deleted) {
        const order = gameOrder[c.sheetId] ?? [];
        gameOrder[c.sheetId] = order.filter((id) => id !== c.entityId);
      }
    } else if (r.status === 'number_taken') {
      update.push({
        ...e,
        decision: { kind: 'numberTaken', currentGameNumber: r.currentGameNumber ?? 0, byDevice: null },
      });
    } else if (c.kind === 'group' || c.kind === 'player') {
      // version_conflict: Entitaet wird komplett ersetzt, der zuletzt eingegebene Stand gilt.
      remove.push(e.id);
      const prev = resendByEntity.get(key);
      if (prev === undefined || prev.seqNo < e.seqNo) {
        resendByEntity.set(key, withNewId(e, { baseVersion: r.version ?? c.baseVersion }));
        replaced.set(e.id, resendByEntity.get(key)!.id);
      }
    } else {
      update.push({ ...e, decision: { kind: 'versionConflict', serverVersion: r.version ?? 0 } });
    }
  }
  update.push(...resendByEntity.values());
  // Wartende Folge-Eintraege eines ersetzten group/player-Eintrags auf den neuen umhaengen.
  for (const q of queued) {
    const to = q.chainedTo === null ? undefined : replaced.get(q.chainedTo);
    if (to !== undefined) update.push({ ...q, chainedTo: to });
  }

  return { state: { ...state, versions, gameOrder }, remove, update };
}

/**
 * Der Aufrufer loescht den alten Datensatz (`entry.id`) und ruft `relinkChain(entries, entry.id, neu.id)`
 * fuer wartende Folge-Eintraege auf.
 */
export function resolveNumberTaken(
  entry: OutboxEntry,
  choice: 'append' | 'discard',
  newExpected: number,
): OutboxEntry | null {
  if (choice === 'discard') return null;
  return withNewId(entry, { expectedGameNumber: newExpected });
}

/**
 * Der Aufrufer loescht den alten Datensatz (`entry.id`) und ruft `relinkChain(entries, entry.id, neu.id)`
 * auf; bei `takeServer` verwirft er per `discardWithChain`.
 */
export function resolveVersionConflict(
  entry: OutboxEntry,
  choice: 'resend' | 'takeServer',
  serverVersion: number,
): OutboxEntry | null {
  if (choice === 'takeServer') return null;
  return withNewId(entry, { baseVersion: serverVersion });
}

/** Ids von `id` und allen transitiv daran verketteten Eintraegen (der Aufrufer entfernt sie). */
export function discardWithChain(entries: readonly OutboxEntry[], id: string): string[] {
  const out = [id];
  for (let i = 0; i < out.length; i++) {
    for (const e of entries) {
      if (e.chainedTo === out[i] && !out.includes(e.id)) out.push(e.id);
    }
  }
  return out;
}

/** Eintraege, die an `oldId` hingen, nun an `newId` (der Aufrufer speichert sie). */
export function relinkChain(
  entries: readonly OutboxEntry[],
  oldId: string,
  newId: string,
): OutboxEntry[] {
  return entries.filter((e) => e.chainedTo === oldId).map((e) => ({ ...e, chainedTo: newId }));
}
