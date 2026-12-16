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
    entries.push({
      id: change.clientChangeId,
      groupId: state.groupId,
      seqNo: ctx.nextSeqNo + entries.length,
      change,
      decision: null,
    });
  }
  return entries;
}

function isGameAdd(e: OutboxEntry): boolean {
  const c = e.change;
  return c.kind === 'game' && !c.deleted && c.baseVersion === 0 && c.expectedGameNumber !== null;
}

/** Naechstes Paket: hoechstens 20 Eintraege in seqNo-Reihenfolge ohne Entscheidung und ohne gesperrte gameAdd. */
export function nextBatch(entries: readonly OutboxEntry[]): OutboxEntry[] {
  const sorted = [...entries].sort((a, b) => a.seqNo - b.seqNo);
  const blockedSheets = new Set<string | null>();
  for (const e of sorted) {
    if (e.decision !== null && isGameAdd(e)) blockedSheets.add(e.change.sheetId);
  }
  return sorted
    .filter((e) => e.decision === null && !(isGameAdd(e) && blockedSheets.has(e.change.sheetId)))
    .slice(0, MAX_BATCH);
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

export function applyPushResults(
  state: SharedGroupState,
  sent: OutboxEntry[],
  res: PushResponse,
): { state: SharedGroupState; remove: string[]; update: OutboxEntry[] } {
  const versions = { ...state.versions };
  const gameOrder: Record<string, string[]> = { ...state.gameOrder };
  const remove: string[] = [];
  const update: OutboxEntry[] = [];
  const resendByEntity = new Map<string, OutboxEntry>();
  const byId = new Map<string, ChangeResult>(res.results.map((r) => [r.clientChangeId, r]));

  for (const e of sent) {
    const r = byId.get(e.id);
    if (r === undefined) continue;
    const c = e.change;
    const key: EntityKey = `${c.kind}:${c.entityId}`;

    if (r.status === 'applied' || r.status === 'duplicate') {
      remove.push(e.id);
      if (r.version !== null) versions[key] = r.version;
      if (c.kind === 'game' && c.sheetId !== null) {
        const order = gameOrder[c.sheetId] ?? [];
        if (c.deleted) {
          gameOrder[c.sheetId] = order.filter((id) => id !== c.entityId);
        } else if (isGameAdd(e) && !order.includes(c.entityId)) {
          gameOrder[c.sheetId] = [...order, c.entityId];
        }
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
      }
    } else {
      update.push({ ...e, decision: { kind: 'versionConflict', serverVersion: r.version ?? 0 } });
    }
  }
  update.push(...resendByEntity.values());

  return { state: { ...state, versions, gameOrder }, remove, update };
}

export function resolveNumberTaken(
  entry: OutboxEntry,
  choice: 'append' | 'discard',
  newExpected: number,
): OutboxEntry | null {
  if (choice === 'discard') return null;
  return withNewId(entry, { expectedGameNumber: newExpected });
}

export function resolveVersionConflict(
  entry: OutboxEntry,
  choice: 'resend' | 'takeServer',
  serverVersion: number,
): OutboxEntry | null {
  if (choice === 'takeServer') return null;
  return withNewId(entry, { baseVersion: serverVersion });
}
