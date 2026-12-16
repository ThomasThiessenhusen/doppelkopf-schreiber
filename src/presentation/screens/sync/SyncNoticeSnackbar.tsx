import { useIsFocused } from '@react-navigation/native';
import { useMemo } from 'react';
import { Snackbar } from 'react-native-paper';

import { useSyncStore } from '@/application/sync/syncStore';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { noticeText } from '@/presentation/screens/sync/decisionText';

interface Props {
  /** Gruppe, deren Hinweise gezeigt werden; `null` = alle Gruppen. */
  readonly groupId: string | null;
}

/** Hinweise des Abgleichs nacheinander als Snackbar (Ruling 31 f); Schliessen entfernt sie. */
export function SyncNoticeSnackbar({ groupId }: Props) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const byGroup = useSyncStore((s) => s.byGroup);

  const current = useMemo(() => {
    const ids = groupId === null ? Object.keys(byGroup) : [groupId];
    for (const id of ids) {
      const notice = byGroup[id]?.notices[0];
      if (notice !== undefined) return { groupId: id, notice };
    }
    return null;
  }, [byGroup, groupId]);

  if (!focused || current === null) return null;
  const dismiss = () => useSyncStore.getState().dismissNotice(current.groupId, 0);
  return (
    <Snackbar
      // Neuer Hinweis = neue Snackbar (eigene Anzeigedauer).
      key={`${current.groupId}:${current.notice.kind}:${current.notice.text}`}
      visible
      onDismiss={dismiss}
      duration={6000}
      action={{ label: t('common.close'), onPress: dismiss }}
    >
      {noticeText(current.notice, t)}
    </Snackbar>
  );
}
