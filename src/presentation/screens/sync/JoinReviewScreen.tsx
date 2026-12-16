import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  Card,
  Dialog,
  HelperText,
  Menu,
  Portal,
  SegmentedButtons,
  Text,
  TextInput,
} from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import {
  applyJoin,
  buildJoinPlan,
  fetchSnapshot,
  NoDisplayNameError,
  validateJoinDecisions,
  type JoinDecisions,
  type JoinPlan,
  type JoinResult,
  type JoinSnapshot,
  type PlayerDecision,
} from '@/application/sync/joinGroup';
import { createSyncApi } from '@/data/sync/syncApi';
import type { Player } from '@/domain/models/player';
import type { RootStackParamList } from '@/navigation/types';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { DisplayNameDialog } from '@/presentation/screens/sync/DisplayNameDialog';
import { joinErrorText } from '@/presentation/screens/sync/joinErrorText';

interface Props {
  readonly joinKey: string;
}

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** Pruefseite: Gruppe ansehen, je Gruppen-Spieler verknuepfen oder neu anlegen, dann beitreten. */
export function JoinReviewScreen({ joinKey }: Props) {
  const { t } = useTranslation();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [snapshot, setSnapshot] = useState<JoinSnapshot | null>(null);
  const [plan, setPlan] = useState<JoinPlan | null>(null);
  const [localPlayers, setLocalPlayers] = useState<readonly Player[]>([]);
  const [decisions, setDecisions] = useState<JoinDecisions>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [nameDialog, setNameDialog] = useState(false);
  const [result, setResult] = useState<JoinResult | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    setSnapshot(null);
    try {
      const snap = await fetchSnapshot(joinKey, createSyncApi());
      const players = await repositories.player().loadAll();
      const p = buildJoinPlan(snap, players);
      setLocalPlayers(players);
      setSnapshot(snap);
      setPlan(p);
      setDecisions(Object.fromEntries(p.players.map((x) => [x.groupPlayerId, x.suggestion])));
    } catch (e) {
      setLoadError(joinErrorText(e, t));
    }
  }, [joinKey, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const blocked = useMemo(
    () => new Set(validateJoinDecisions(decisions, localPlayers)),
    [decisions, localPlayers],
  );

  function setDecision(id: string, d: PlayerDecision) {
    setDecisions((cur) => ({ ...cur, [id]: d }));
    setJoinError(null);
  }

  async function join(afterNameDialog = false) {
    if (snapshot === null) return;
    setRunning(true);
    setJoinError(null);
    try {
      setResult(await applyJoin(snapshot, decisions));
    } catch (e) {
      if (e instanceof NoDisplayNameError && !afterNameDialog) setNameDialog(true);
      else setJoinError(joinErrorText(e, t));
    } finally {
      setRunning(false);
    }
  }

  function finish() {
    setResult(null);
    navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
  }

  if (loadError !== null) {
    return (
      <View style={{ flex: 1, padding: 24, gap: 16, justifyContent: 'center' }}>
        <Text variant="bodyLarge">{loadError}</Text>
        <Button mode="contained" onPress={() => void load()}>
          {t('common.retry')}
        </Button>
        <Button onPress={() => navigation.goBack()}>{t('common.close')}</Button>
      </View>
    );
  }
  if (plan === null || snapshot === null) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
        <ActivityIndicator />
        <Text variant="bodyMedium">{t('sync.joinLoading')}</Text>
      </View>
    );
  }

  return (
    <>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }} keyboardShouldPersistTaps="handled">
        <Text variant="titleMedium">
          {t('sync.joinGroupSummary', {
            name: plan.groupName,
            sheets: plan.sheets,
            games: plan.games,
          })}
        </Text>
        <Text variant="titleSmall">{t('sync.joinPlayersTitle')}</Text>
        <Text variant="bodySmall">{t('sync.joinPlayersHint')}</Text>
        <Button
          mode="outlined"
          icon="check-all"
          onPress={() =>
            setDecisions(Object.fromEntries(plan.players.map((x) => [x.groupPlayerId, x.suggestion])))
          }
        >
          {t('sync.joinAcceptAll')}
        </Button>

        {plan.players.map((p) => (
          <PlayerCard
            key={p.groupPlayerId}
            groupName={p.groupName}
            decision={decisions[p.groupPlayerId]!}
            suggestion={p.suggestion}
            localPlayers={localPlayers}
            decisions={decisions}
            isBlocked={blocked.has(p.groupPlayerId)}
            onChange={(d) => setDecision(p.groupPlayerId, d)}
          />
        ))}

        {blocked.size > 0 && (
          <HelperText type="error" visible>
            {t('sync.joinBlockedSummary')}
          </HelperText>
        )}
        {joinError !== null && (
          <HelperText type="error" visible>
            {joinError}
          </HelperText>
        )}
        <Button
          mode="contained"
          loading={running}
          disabled={running || blocked.size > 0}
          onPress={() => void join()}
        >
          {running ? t('sync.joinRunning') : t('sync.joinConfirm')}
        </Button>
      </ScrollView>

      <DisplayNameDialog
        visible={nameDialog}
        onDismiss={() => setNameDialog(false)}
        onSaved={() => void join(true)}
      />

      <Portal>
        <Dialog visible={result !== null} dismissable={false}>
          <Dialog.Title>{t('sync.joinDone')}</Dialog.Title>
          <Dialog.Content style={{ gap: 8 }}>
            <Text variant="bodyMedium">
              {result?.alreadyJoined === true ? t('sync.joinAlreadyJoined') : t('sync.joinDoneBody')}
            </Text>
            {(result?.notices.length ?? 0) > 0 && (
              <>
                <Text variant="titleSmall">{t('sync.joinNoticesTitle')}</Text>
                {result?.notices.map((n, i) => (
                  <Text key={i} variant="bodySmall">
                    {noticeText(n.kind, n.text, t)}
                  </Text>
                ))}
              </>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button mode="contained" onPress={finish}>
              {t('sync.joinOk')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </>
  );
}

function noticeText(
  kind: string,
  text: string,
  t: (k: string, p?: Record<string, unknown>) => string,
): string {
  switch (kind) {
    case 'localCopyKept':
      return t('sync.joinNoticeLocalCopyKept', { text });
    case 'unknownPlayerCreated':
      return t('sync.joinNoticeUnknownPlayerCreated', { text });
    case 'recordSkipped':
      return t('sync.joinNoticeRecordSkipped', { text });
    default:
      return t('sync.joinNoticeOther', { text });
  }
}

interface CardProps {
  readonly groupName: string;
  readonly decision: PlayerDecision;
  readonly suggestion: PlayerDecision;
  readonly localPlayers: readonly Player[];
  readonly decisions: JoinDecisions;
  readonly isBlocked: boolean;
  readonly onChange: (d: PlayerDecision) => void;
}

function PlayerCard({
  groupName,
  decision,
  suggestion,
  localPlayers,
  decisions,
  isBlocked,
  onChange,
}: CardProps) {
  const { t } = useTranslation();
  const [menu, setMenu] = useState(false);
  const mode = 'link' in decision ? 'link' : 'new';
  const linked = 'link' in decision ? localPlayers.find((p) => p.id === decision.link) : undefined;
  const takenNames = new Set(localPlayers.map((p) => nameKey(p.playerName)));

  let blockText: string | null = null;
  if (isBlocked) {
    if ('link' in decision) blockText = t('sync.joinBlockedLinkTwice');
    else if (nameKey(decision.createNew) === '') blockText = t('sync.joinBlockedNameEmpty');
    else blockText = t('sync.joinBlockedNameTaken');
  }

  function switchMode(m: string) {
    if (m === 'link') {
      if ('link' in suggestion) onChange(suggestion);
      else {
        const free = localPlayers.find(
          (p) => !Object.values(decisions).some((d) => 'link' in d && d.link === p.id),
        );
        onChange({ link: (free ?? localPlayers[0])?.id ?? '' });
      }
    } else {
      onChange('createNew' in suggestion ? suggestion : { createNew: groupName });
    }
  }

  return (
    <Card mode="outlined" style={isBlocked ? { borderColor: 'red' } : undefined}>
      <Card.Title title={groupName} titleVariant="titleSmall" />
      <Card.Content style={{ gap: 8 }}>
        <SegmentedButtons
          value={mode}
          onValueChange={switchMode}
          buttons={[
            { value: 'link', label: t('sync.joinLinkWith'), disabled: localPlayers.length === 0 },
            { value: 'new', label: t('sync.joinCreateNew') },
          ]}
        />
        {'link' in decision ? (
          <Menu
            visible={menu}
            onDismiss={() => setMenu(false)}
            anchor={
              <Button mode="outlined" icon="account" onPress={() => setMenu(true)}>
                {linked?.playerName ?? t('sync.joinPickLocal')}
              </Button>
            }
          >
            {localPlayers.length === 0 && <Menu.Item title={t('sync.joinNoLocalPlayers')} disabled />}
            {localPlayers.map((p) => (
              <Menu.Item
                key={p.id}
                title={p.playerName}
                onPress={() => {
                  setMenu(false);
                  onChange({ link: p.id });
                }}
              />
            ))}
          </Menu>
        ) : (
          <TextInput
            label={t('sync.joinNewNameLabel')}
            mode="outlined"
            value={decision.createNew}
            maxLength={40}
            error={isBlocked || takenNames.has(nameKey(decision.createNew))}
            onChangeText={(v) => onChange({ createNew: v })}
          />
        )}
        {blockText !== null && (
          <HelperText type="error" visible>
            {blockText}
          </HelperText>
        )}
      </Card.Content>
    </Card>
  );
}
