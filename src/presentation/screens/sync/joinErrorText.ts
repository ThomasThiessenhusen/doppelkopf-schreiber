import {
  JoinConflictError,
  JoinDecisionError,
  JoinSnapshotError,
  NoDisplayNameError,
} from '@/application/sync/joinGroup';
import { SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';

type TFunc = (key: string, params?: Record<string, unknown>) => string;

/** Verstaendlicher Text zu einem Fehler beim Laden oder Beitreten. */
export function joinErrorText(e: unknown, t: TFunc): string {
  if (e instanceof SyncOfflineError) return t('sync.joinErrOffline');
  if (e instanceof SyncHttpError) {
    if (e.status === 404) return t('sync.joinErrNotFound');
    if (e.status === 410) return t('sync.joinErrGone');
  }
  if (e instanceof JoinConflictError) {
    return e.reason === 'alreadyShared' ? t('sync.joinErrAlreadyShared') : t('sync.joinErrLocalClash');
  }
  if (e instanceof JoinSnapshotError) return t('sync.joinErrSnapshot', { error: e.message });
  if (e instanceof JoinDecisionError) return t('sync.joinErrDecisions');
  if (e instanceof NoDisplayNameError) return t('sync.joinErrNoName');
  return t('sync.joinErrOther', { error: e instanceof Error ? e.message : String(e) });
}
