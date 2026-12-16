import type { Notice } from '@/application/sync/applyRemote';
import { PayloadTooLargeError } from '@/application/sync/payloads';
import { isStaleSyncError } from '@/application/sync/syncErrors';
import type { GroupSyncView } from '@/application/sync/syncStore';
import {
  NameTakenError,
  StaleSheetError,
  SyncLimitError,
} from '@/application/sync/syncingRepositories';
import type { OutboxEntry } from '@/data/sync/syncState';
import { formatTime } from '@/domain/dateTimeInput';

type TFunc = (key: string, params?: Record<string, unknown>) => string;

/**
 * Text des Dialogs "Spielnummer vergeben": "Spiel 7 wurde gerade von Anna eingetragen. Als Spiel 8
 * hinzufuegen?" (ohne Geraetenamen neutral). `sittingOutName`: wer bei 5 Spielern an der neuen
 * Position laut Reihenfolge aussetzen wuerde, wenn das vom eingetragenen Aussetzer abweicht.
 */
export function numberTakenText(
  entry: OutboxEntry,
  sittingOutName: string | null,
  t: TFunc,
): string {
  const d = entry.decision;
  const next = d?.kind === 'numberTaken' ? d.currentGameNumber : 0;
  const device = d?.kind === 'numberTaken' ? d.byDevice : null;
  const taken = entry.change.expectedGameNumber ?? Math.max(1, next - 1);
  const main =
    device !== null && device.trim() !== ''
      ? t('sync.numberTakenBy', { taken, device, next })
      : t('sync.numberTakenNeutral', { taken, next });
  if (sittingOutName === null) return main;
  return `${main} ${t('sync.numberTakenSittingOut', { next, name: sittingOutName })}`;
}

/** Nie vom Server angenommenes neues Spiel bzw. neuer Bogen. */
function isNew(entry: OutboxEntry): boolean {
  return entry.change.baseVersion === 0 && !entry.change.deleted;
}

/** Text des Dialogs "vom Server abgelehnt" (nur Verwerfen moeglich, Ruling 15/31 b). */
export function rejectedText(entry: OutboxEntry, t: TFunc): string {
  const error = entry.decision?.kind === 'rejected' ? entry.decision.error : '';
  const main = t('sync.rejectedBody', { error });
  const c = entry.change;
  if (c.kind === 'sheet' && isNew(entry)) return `${main} ${t('sync.rejectedSheetKept')}`;
  if (c.kind === 'game' && isNew(entry) && c.expectedGameNumber !== null) {
    return `${main} ${t('sync.rejectedGameRemoved')}`;
  }
  return main;
}

/** Verstaendlicher Text zu einem Fehler beim Speichern in einer (geteilten) Gruppe (Ruling 31 e). */
export function saveErrorText(e: unknown, t: TFunc): string {
  if (e instanceof NameTakenError) return t('sync.errNameTaken', { name: e.playerName });
  if (e instanceof SyncLimitError) return t('sync.errSyncLimit');
  if (e instanceof PayloadTooLargeError) return t('sync.errPayloadTooLarge');
  if (e instanceof StaleSheetError) return t('sync.errStaleSheet');
  return t('sync.actionFailed', { error: e instanceof Error ? e.message : String(e) });
}

/** Hinweis des Abgleichs als Snackbar-Text (Ruling 31 f). */
export function noticeText(notice: Notice, t: TFunc): string {
  const text = notice.text;
  switch (notice.kind) {
    case 'groupRenamed':
      return t('sync.noticeGroupRenamed', { text });
    case 'playerRenamedInGroup':
      return t('sync.noticePlayerRenamed', { text });
    case 'unknownPlayerCreated':
      return t('sync.noticeUnknownPlayerCreated', { text });
    case 'placeholderNameTaken':
      return t('sync.noticePlaceholderNameTaken', { text });
    case 'recordSkipped':
      return t('sync.noticeRecordSkipped', { text });
    case 'changeRejected':
      return t('sync.noticeChangeRejected', { text });
    case 'syncError':
      return t('sync.noticeSyncError', { text });
    case 'localCopyKept':
      return t('sync.noticeLocalCopyKept', { text });
  }
}

/**
 * true, wenn ein resolve*-Aufruf scheiterte, weil der Eintrag inzwischen weg oder schon geklaert ist
 * (Ruling 31 d): dann nur neu laden, keine Fehlermeldung.
 */
export function isStaleResolveError(e: unknown): boolean {
  // Ruling 32: typisierte Fehler aus dem syncStore statt Textvergleich.
  return isStaleSyncError(e);
}

/** Statuszeile im Bogen: synchron / nicht synchron seit HH:MM / nicht mehr geteilt / wird geteilt. */
export function syncStatusText(
  status: GroupSyncView['status'],
  lastSyncAt: Date | null,
  t: TFunc,
): string {
  switch (status) {
    case 'unshared':
      return t('sync.statusUnshared');
    case 'sharing':
      return t('sync.statusSharing');
    case 'offline':
      return lastSyncAt === null
        ? t('sync.sheetOutOfSyncNever')
        : t('sync.sheetOutOfSyncSince', { time: formatTime(lastSyncAt) });
    case 'idle':
    case 'syncing':
      return t('sync.sheetInSync');
  }
}
