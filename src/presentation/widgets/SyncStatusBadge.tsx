import { View } from 'react-native';
import { Text } from 'react-native-paper';

import type { GroupSyncView } from '@/application/sync/syncStore';
import type { SharedGroupState } from '@/data/sync/syncState';
import { useTranslation } from '@/presentation/i18n/useTranslation';

interface Props {
  /** Gespeicherter Sync-Zustand der Gruppe; `null` = nicht geteilt (nichts anzeigen). */
  readonly state: SharedGroupState | null;
  readonly view: GroupSyncView | undefined;
  readonly admin: boolean;
}

/** Statuszeile einer geteilten Gruppe: Geteilt / Wird geteilt / Offline / Nicht mehr geteilt (+ Admin). */
export function SyncStatusBadge({ state, view, admin }: Props) {
  const { t } = useTranslation();
  if (state === null) return null;

  let label: string;
  let problem = false;
  if (state.status === 'unshared' || view?.status === 'unshared') {
    label = t('sync.statusUnshared');
    problem = true;
  } else if (!state.serverCreated || view?.status === 'sharing') {
    label = t('sync.statusSharing');
  } else if (view?.status === 'offline') {
    label = t('sync.statusOffline');
    problem = true;
  } else if (view?.status === 'syncing') {
    label = t('sync.statusSyncing');
  } else {
    label = t('sync.statusShared');
  }
  const lastSync =
    view?.lastSyncAt != null
      ? t('sync.lastSync', { time: view.lastSyncAt.toLocaleTimeString() })
      : null;

  return (
    <View style={{ gap: 2 }}>
      <Text variant="labelMedium" style={{ fontWeight: '600', opacity: problem ? 1 : 0.8 }}>
        {admin ? `${label} · ${t('sync.statusAdmin')}` : label}
      </Text>
      {lastSync !== null && <Text variant="bodySmall">{lastSync}</Text>}
    </View>
  );
}
