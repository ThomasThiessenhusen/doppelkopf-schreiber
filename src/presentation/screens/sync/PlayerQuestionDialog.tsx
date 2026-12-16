import { useIsFocused } from '@react-navigation/native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Button, Dialog, Portal, Text, TextInput, useTheme } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import type { PlayerQuestion } from '@/application/sync/applyRemote';
import { mergeInGroup, renameInGroup } from '@/application/sync/groupPlayers';
import { useSyncStore, type QuestionAnswer } from '@/application/sync/syncStore';
import { NameTakenError, nameKey } from '@/application/sync/syncingRepositories';
import type { SharedGroupState } from '@/data/sync/syncState';
import { playerDisplayName, type Player } from '@/domain/models/player';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { saveErrorText } from '@/presentation/screens/sync/decisionText';

interface Props {
  /** Gruppe, deren Fragen gezeigt werden; `null` = alle Gruppen. */
  readonly groupId: string | null;
}

/** Zwei aktive Gruppen-Spieler mit gleichem Namen (Vergleich trim + Kleinschreibung). */
interface Duplicate {
  readonly groupId: string;
  readonly name: string;
  readonly keepId: string;
  readonly otherId: string;
}

/** Erstes Paar gleichnamiger Gruppen-Spieler einer Gruppe (Aliase zaehlen nicht). */
function firstDuplicate(state: SharedGroupState): Duplicate | null {
  const seen = new Map<string, string>();
  for (const [id, link] of Object.entries(state.playerLinks)) {
    if (link.aliasOf !== undefined) continue;
    const key = nameKey(link.groupName);
    const prev = seen.get(key);
    if (prev !== undefined) {
      return { groupId: state.groupId, name: link.groupName, keepId: prev, otherId: id };
    }
    seen.set(key, id);
  }
  return null;
}

/**
 * Spielerfragen des Abgleichs (neuer Gruppen-Spieler mit gleichnamigem lokalen Spieler,
 * zusammengefuehrte Gruppen-Spieler) und "Dieselbe Person?" bei doppeltem Namen in der Gruppe.
 * Nie wird ungefragt verknuepft oder zusammengefuehrt.
 */
export function PlayerQuestionDialog({ groupId }: Props) {
  const focused = useIsFocused();
  const byGroup = useSyncStore((s) => s.byGroup);
  const [groupNames, setGroupNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [players, setPlayers] = useState<readonly Player[]>([]);
  const [duplicate, setDuplicate] = useState<Duplicate | null>(null);
  /** Abgelehnte Duplikat-Fragen (bis zum naechsten Laden des Bildschirms). */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());

  const question = useMemo(() => {
    const ids = groupId === null ? Object.keys(byGroup) : [groupId];
    for (const id of ids) {
      const q = byGroup[id]?.question ?? null;
      if (q !== null) return { groupId: id, question: q };
    }
    return null;
  }, [byGroup, groupId]);

  // Nach jedem Abgleich: Namen, lokale Spieler und doppelte Gruppennamen neu laden.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [groups, localPlayers, states] = await Promise.all([
        repositories.sheetGroup().loadAll(),
        repositories.player().loadAll(),
        repositories.syncState().loadAllGroups(),
      ]);
      if (cancelled) return;
      setGroupNames(new Map(groups.map((g) => [g.id, g.name])));
      setPlayers(localPlayers);
      let dup: Duplicate | null = null;
      for (const s of states) {
        if (s.status !== 'shared' || (groupId !== null && s.groupId !== groupId)) continue;
        const d = firstDuplicate(s);
        if (d !== null && !skipped.has(`${d.groupId}:${d.keepId}:${d.otherId}`)) {
          dup = d;
          break;
        }
      }
      setDuplicate(dup);
    })().catch((e: unknown) => console.warn('Spielerfragen nicht lesbar', e));
    return () => {
      cancelled = true;
    };
  }, [byGroup, groupId, skipped]);

  if (!focused) return null;
  if (question !== null) {
    return (
      <QuestionDialog
        key={JSON.stringify(question.question)}
        groupId={question.groupId}
        groupName={groupNames.get(question.groupId) ?? ''}
        question={question.question}
        players={players}
      />
    );
  }
  if (duplicate !== null) {
    const id = `${duplicate.groupId}:${duplicate.keepId}:${duplicate.otherId}`;
    return (
      <DuplicateDialog
        key={id}
        duplicate={duplicate}
        groupName={groupNames.get(duplicate.groupId) ?? ''}
        onSkip={() => setSkipped((prev) => new Set([...prev, id]))}
      />
    );
  }
  return null;
}

function QuestionDialog({
  groupId,
  groupName,
  question,
  players,
}: {
  groupId: string;
  groupName: string;
  question: PlayerQuestion;
  players: readonly Player[];
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState<string | null>(null);

  const nameOf = (id: string) => {
    const p = players.find((x) => x.id === id);
    return p === undefined ? '?' : playerDisplayName(p);
  };

  async function answer(a: QuestionAnswer) {
    setBusy(true);
    setError(null);
    try {
      await useSyncStore.getState().answerQuestion(groupId, a);
    } catch (e) {
      setError(saveErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const nameTaken =
    newName !== null && players.some((p) => nameKey(p.playerName) === nameKey(newName));

  let title: string;
  let body: string;
  let actions: React.ReactNode;
  if (question.kind === 'newGroupPlayer') {
    title = t('sync.questionNewPlayerTitle', { group: groupName });
    body = t('sync.questionNewPlayerBody', {
      name: question.groupName,
      local: nameOf(question.sameNameLocalId),
    });
    actions =
      newName === null ? (
        <>
          <Button disabled={busy} onPress={() => setNewName(`${question.groupName} (2)`)}>
            {t('sync.questionCreateNew')}
          </Button>
          <Button
            mode="contained"
            disabled={busy}
            onPress={() => void answer({ link: question.sameNameLocalId })}
          >
            {t('sync.questionLink')}
          </Button>
        </>
      ) : (
        <>
          <Button disabled={busy} onPress={() => setNewName(null)}>
            {t('common.cancel')}
          </Button>
          <Button
            mode="contained"
            disabled={busy || nameTaken || newName.trim() === ''}
            onPress={() => void answer({ createNew: newName })}
          >
            {t('sync.questionCreateNew')}
          </Button>
        </>
      );
  } else {
    title = t('sync.questionMergedTitle');
    body = t('sync.questionMergedBody', {
      group: groupName,
      a: nameOf(question.localA),
      b: nameOf(question.localB),
    });
    actions = (
      <>
        <Button disabled={busy} onPress={() => void answer({ mergeTo: question.localA })}>
          {nameOf(question.localA)}
        </Button>
        <Button disabled={busy} onPress={() => void answer({ mergeTo: question.localB })}>
          {nameOf(question.localB)}
        </Button>
      </>
    );
  }

  return (
    <Portal>
      <Dialog visible dismissable={false}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">{body}</Text>
          <Text variant="bodySmall">{t('sync.questionPausedHint')}</Text>
          {newName !== null && (
            <TextInput
              mode="outlined"
              label={t('sync.questionNewNameLabel')}
              value={newName}
              onChangeText={setNewName}
              error={nameTaken}
              autoFocus
            />
          )}
          {nameTaken && (
            <Text variant="bodySmall" style={{ color: theme.colors.error }}>
              {t('sync.questionNameTaken')}
            </Text>
          )}
          {busy && <ActivityIndicator />}
          {error !== null && (
            <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
              {error}
            </Text>
          )}
        </Dialog.Content>
        <Dialog.Actions style={{ flexWrap: 'wrap' }}>{actions}</Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

/** "Dieselbe Person?": Ja = in der Gruppe zusammenfuehren, Nein = einen der beiden umbenennen. */
function DuplicateDialog({
  duplicate,
  groupName,
  onSkip,
}: {
  duplicate: Duplicate;
  groupName: string;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rename, setRename] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(
        e instanceof NameTakenError ? t('sync.nameInGroupTaken') : saveErrorText(e, t),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <Dialog visible dismissable={!busy} onDismiss={onSkip}>
        <Dialog.Title>{t('sync.duplicateTitle')}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">
            {t('sync.duplicateBody', { group: groupName, name: duplicate.name })}
          </Text>
          {rename !== null && (
            <TextInput
              mode="outlined"
              label={t('sync.duplicateRenameLabel')}
              value={rename}
              onChangeText={setRename}
              autoFocus
            />
          )}
          {busy && <ActivityIndicator />}
          {error !== null && (
            <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
              {error}
            </Text>
          )}
        </Dialog.Content>
        <Dialog.Actions style={{ flexWrap: 'wrap' }}>
          <Button disabled={busy} onPress={onSkip}>
            {t('sync.decisionLater')}
          </Button>
          {rename === null ? (
            <>
              <Button disabled={busy} onPress={() => setRename(`${duplicate.name} 2`)}>
                {t('sync.duplicateRename')}
              </Button>
              <Button
                mode="contained"
                disabled={busy}
                onPress={() =>
                  void run(() => mergeInGroup(duplicate.groupId, duplicate.keepId, duplicate.otherId))
                }
              >
                {t('sync.duplicateSame')}
              </Button>
            </>
          ) : (
            <Button
              mode="contained"
              disabled={busy || rename.trim() === ''}
              onPress={() =>
                void run(() => renameInGroup(duplicate.groupId, duplicate.otherId, rename))
              }
            >
              {t('sync.renameAlsoYes')}
            </Button>
          )}
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
