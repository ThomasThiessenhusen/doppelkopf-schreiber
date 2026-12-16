import { useCallback, useEffect, useState } from 'react';
import { Share, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { ActivityIndicator, Button, Dialog, Portal, Text } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import {
  checkShareable,
  inviteLink,
  ShareCheckError,
  shareGroup,
  webJoinLink,
  type ShareProblem,
} from '@/application/sync/shareGroup';
import { createSyncApi, SyncOfflineError } from '@/data/sync/syncApi';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { DisplayNameDialog } from '@/presentation/screens/sync/DisplayNameDialog';
import { shareProblemsText } from '@/presentation/screens/sync/shareProblemsText';

interface ShareProps {
  /** `null` = Dialog geschlossen. */
  readonly group: SheetGroup | null;
  readonly onDismiss: () => void;
  /** Teilen ist gelungen (der Aufrufer oeffnet danach z. B. den Einladungsdialog). */
  readonly onShared: (group: SheetGroup) => void;
}

/** Bestaetigung und Vorabpruefung vor dem Teilen einer lokalen Gruppe. */
export function ShareGroupDialog({ group, onDismiss, onShared }: ShareProps) {
  const { t } = useTranslation();
  const [problems, setProblems] = useState<ShareProblem[] | null>(null);
  const [reshare, setReshare] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameDialog, setNameDialog] = useState(false);
  const groupId = group?.id ?? null;

  const check = useCallback(async () => {
    if (groupId === null) return;
    setProblems(null);
    const [found, state] = await Promise.all([
      checkShareable(groupId),
      repositories.syncState().loadGroup(groupId),
    ]);
    setProblems(found);
    setReshare(state !== null && state.status === 'unshared');
  }, [groupId]);

  useEffect(() => {
    setError(null);
    setRunning(false);
    void check().catch((e: unknown) => setError(String(e)));
  }, [check]);

  async function share() {
    if (group === null) return;
    setRunning(true);
    setError(null);
    try {
      await shareGroup(group.id, createSyncApi());
      onShared(group);
    } catch (e) {
      if (e instanceof ShareCheckError) setProblems(e.problems);
      else if (e instanceof SyncOfflineError) setError(t('sync.shareOffline'));
      else setError(t('sync.shareFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setRunning(false);
    }
  }

  const lines = problems === null ? [] : shareProblemsText(problems, t);
  const needsName = problems?.some((p) => p.kind === 'noDisplayName') ?? false;

  return (
    <Portal>
      <Dialog visible={group !== null} onDismiss={running ? undefined : onDismiss}>
        <Dialog.Title>{t('sync.shareTitle', { name: group?.name ?? '' })}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">{t('sync.shareIntro')}</Text>
          {reshare && <Text variant="bodyMedium">{t('sync.shareNewKeysHint')}</Text>}
          {problems === null && error === null && <ActivityIndicator />}
          {lines.length > 0 && (
            <View style={{ gap: 6 }}>
              <Text variant="titleSmall">{t('sync.shareCheckTitle')}</Text>
              {lines.map((l, i) => (
                <Text key={i} variant="bodyMedium">
                  {`• ${l}`}
                </Text>
              ))}
            </View>
          )}
          {needsName && (
            <Button mode="outlined" onPress={() => setNameDialog(true)}>
              {t('sync.setNameButton')}
            </Button>
          )}
          {running && (
            <View style={{ gap: 8 }}>
              <ActivityIndicator />
              <Text variant="bodyMedium">{t('sync.shareRunning')}</Text>
            </View>
          )}
          {error !== null && (
            <Text variant="bodyMedium" style={{ color: 'red' }}>
              {error}
            </Text>
          )}
        </Dialog.Content>
        <Dialog.Actions>
          <Button disabled={running} onPress={onDismiss}>
            {t('common.cancel')}
          </Button>
          <Button
            mode="contained"
            disabled={running || problems === null || problems.length > 0}
            onPress={() => void share()}
          >
            {t('sync.shareConfirm')}
          </Button>
        </Dialog.Actions>
      </Dialog>
      <DisplayNameDialog
        visible={nameDialog}
        onDismiss={() => setNameDialog(false)}
        onSaved={() => void check()}
      />
    </Portal>
  );
}

interface InviteProps {
  readonly group: SheetGroup | null;
  readonly onDismiss: () => void;
}

/** Einladung: Link, QR-Code und System-Teilen (Link und Browser-Beitritt). */
export function InviteDialog({ group, onDismiss }: InviteProps) {
  const { t } = useTranslation();
  const [key, setKey] = useState<string | null>(null);
  const groupId = group?.id ?? null;

  useEffect(() => {
    setKey(null);
    if (groupId === null) return;
    let cancelled = false;
    void repositories
      .syncState()
      .loadGroup(groupId)
      .then((state) => {
        if (!cancelled && state !== null) setKey(state.groupKey);
      });
    return () => {
      cancelled = true;
    };
  }, [groupId]);

  const link = key === null ? null : inviteLink(key);

  function send() {
    if (group === null || link === null) return;
    // Im Web ohne Share-API schlaegt das fehl; der Link bleibt als Text sichtbar und kopierbar.
    void Share.share({ message: t('sync.inviteShareMessage', { name: group.name, link }) }).catch(
      () => undefined,
    );
  }

  return (
    <Portal>
      <Dialog visible={group !== null} onDismiss={onDismiss}>
        <Dialog.Title>{t('sync.inviteTitle', { name: group?.name ?? '' })}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          {link === null ? (
            <ActivityIndicator accessibilityLabel={t('sync.inviteLoading')} />
          ) : (
            <>
              <Text variant="bodyMedium">{t('sync.inviteHint')}</Text>
              <View style={{ alignItems: 'center', padding: 12, backgroundColor: 'white' }}>
                <QRCode value={link} size={200} />
              </View>
              <View>
                <Text variant="labelMedium">{t('sync.inviteLinkLabel')}</Text>
                <Text variant="bodySmall" selectable>
                  {link}
                </Text>
              </View>
              <View>
                <Text variant="labelMedium">{t('sync.inviteWebLabel')}</Text>
                <Text variant="bodySmall" selectable>
                  {webJoinLink(key!)}
                </Text>
              </View>
              <Text variant="bodySmall">{t('sync.inviteSecretHint')}</Text>
            </>
          )}
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss}>{t('common.close')}</Button>
          <Button mode="contained" icon="share-variant" disabled={link === null} onPress={send}>
            {t('sync.inviteShareButton')}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
