import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Icon, Text, useTheme } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import { useSyncStore, type GroupSyncView } from '@/application/sync/syncStore';
import { canAddGame } from '@/application/sync/syncingRepositories';
import type { OutboxEntry, SharedGroupState } from '@/data/sync/syncState';
import type { GameSheet } from '@/domain/models/gameSheet';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { syncStatusText } from '@/presentation/screens/sync/decisionText';

/** Gehoert ein Ausgangseintrag zu diesem Bogen (Bogenkopf oder Spiel)? */
export function entryBelongsToSheet(e: OutboxEntry, sheetId: string): boolean {
  return e.change.sheetId === sheetId || (e.change.kind === 'sheet' && e.change.entityId === sheetId);
}

export interface SheetSyncInfo {
  /** Gespeicherter Sync-Zustand; `null` = Bogen liegt in keiner geteilten Gruppe. */
  readonly state: SharedGroupState | null;
  readonly view: GroupSyncView | undefined;
  /** Offene Eintraege dieses Bogens (Ausgang). */
  readonly entries: readonly OutboxEntry[];
  /** Spiel-ID -> Markierung fuer die Rundenansicht. */
  readonly marks: ReadonlyMap<string, 'pending' | 'decision'>;
  /** false, wenn der geteilte Bogen das Server-Limit (100 Spiele) erreicht hat. */
  readonly canAdd: boolean;
}

/** Sync-Zustand des offenen Bogens; laedt neu, wenn der Abgleich seinen Status aendert. */
export function useSheetSyncInfo(sheet: GameSheet): SheetSyncInfo {
  const groupId = sheet.groupId;
  const view = useSyncStore((s) => (groupId === null ? undefined : s.byGroup[groupId]));
  const [state, setState] = useState<SharedGroupState | null>(null);
  const [entries, setEntries] = useState<readonly OutboxEntry[]>([]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (groupId === null) {
        if (!cancelled) {
          setState(null);
          setEntries([]);
        }
        return;
      }
      const sync = repositories.syncState();
      const s = await sync.loadGroup(groupId);
      const all = s === null ? [] : await sync.loadOutbox(groupId);
      if (cancelled) return;
      setState(s);
      setEntries(all.filter((e) => entryBelongsToSheet(e, sheet.id)));
    })().catch((e: unknown) => console.warn('Sync-Zustand nicht lesbar', e));
    return () => {
      cancelled = true;
    };
  }, [groupId, sheet, view]);

  return useMemo(() => {
    const marks = new Map<string, 'pending' | 'decision'>();
    for (const e of entries) {
      if (e.change.kind !== 'game') continue;
      if (e.decision !== null) marks.set(e.change.entityId, 'decision');
      else if (!marks.has(e.change.entityId)) marks.set(e.change.entityId, 'pending');
    }
    const shared = state !== null && state.status === 'shared';
    return { state, view, entries, marks, canAdd: canAddGame(sheet, shared) };
  }, [state, view, entries, sheet]);
}

interface Props {
  readonly info: SheetSyncInfo;
  /** Zeigt zurueckgestellte Entscheidungen wieder an. */
  readonly onShowDecisions: () => void;
  readonly onNewSheet: () => void;
}

/** Statuszeile des Bogens in einer geteilten Gruppe: Abgleich, offene Eintraege, Spiel-Grenze. */
export function SheetSyncBar({ info, onShowDecisions, onNewSheet }: Props) {
  const { t } = useTranslation();
  const theme = useTheme();
  const { state, view, entries } = info;
  if (state === null) return null;

  const status: GroupSyncView['status'] =
    state.status === 'unshared'
      ? 'unshared'
      : !state.serverCreated
        ? 'sharing'
        : (view?.status ?? 'idle');
  const problem = status === 'offline' || status === 'unshared';
  const decisions = entries.filter((e) => e.decision !== null).length;
  const pending = entries.length - decisions;

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 8, gap: 4 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Icon
          source={problem ? 'cloud-off-outline' : 'cloud-check-outline'}
          size={16}
          color={problem ? theme.colors.error : theme.colors.onSurfaceVariant}
        />
        <Text
          variant="bodySmall"
          style={{ color: problem ? theme.colors.error : theme.colors.onSurfaceVariant }}
        >
          {syncStatusText(status, view?.lastSyncAt ?? null, t)}
        </Text>
        {pending > 0 && status !== 'unshared' && (
          <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
            {`· ${t('sync.sheetPending', { count: pending })}`}
          </Text>
        )}
        {status === 'offline' && (
          <Button
            compact
            mode="text"
            onPress={() =>
              void useSyncStore
                .getState()
                .syncNow(state.groupId)
                .catch((err: unknown) => console.warn('Abgleich fehlgeschlagen', err))
            }
          >
            {t('sync.sheetSyncNow')}
          </Button>
        )}
      </View>
      {decisions > 0 && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Icon source="alert-circle" size={16} color={theme.colors.error} />
          <Text variant="bodySmall" style={{ color: theme.colors.error, flex: 1 }}>
            {t('sync.sheetDecisions', { count: decisions })}
          </Text>
          <Button compact mode="text" onPress={onShowDecisions}>
            {t('sync.sheetShowDecision')}
          </Button>
        </View>
      )}
      {!info.canAdd && (
        <Card mode="outlined" style={{ marginTop: 4 }}>
          <Card.Content style={{ gap: 8 }}>
            <Text variant="bodyMedium">{t('sync.gameLimitReached')}</Text>
            <Button mode="contained-tonal" icon="plus" onPress={onNewSheet}>
              {t('sync.gameLimitNewSheet')}
            </Button>
          </Card.Content>
        </Card>
      )}
    </View>
  );
}
