import { useIsFocused } from '@react-navigation/native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Button, Dialog, Portal, Text, TextInput, useTheme } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import type { PlayerQuestion } from '@/application/sync/applyRemote';
import { mergeInGroup, renameInGroup } from '@/application/sync/groupPlayers';
import { useSyncStore, type QuestionAnswer } from '@/application/sync/syncStore';
import { nameKey } from '@/application/sync/syncingRepositories';
import { playerDisplayName, type Player } from '@/domain/models/player';
import { useSyncTick } from '@/presentation/hooks/useSyncTick';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { MAX_TEXT_LENGTH } from '@/presentation/inputLimits';
import { isStaleResolveError } from '@/presentation/screens/sync/decisionText';
import {
  duplicateChoice,
  type DuplicateChoice,
  type DuplicateOption,
} from '@/presentation/screens/sync/duplicateChoice';
import { linkErrorText } from '@/presentation/screens/sync/PlayerGroupLinks';

interface Props {
  /** Gruppe, deren Fragen gezeigt werden; `null` = alle Gruppen. */
  readonly groupId: string | null;
}

/** Schritte des Dialogs "Dieselbe Person?". */
type Step =
  | { kind: 'ask' }
  | { kind: 'pickKeep' }
  | { kind: 'pickRename' }
  | { kind: 'rename'; groupPlayerId: string; name: string };

/**
 * Spielerfragen des Abgleichs (neuer Gruppen-Spieler mit gleichnamigem lokalen Spieler,
 * zusammengefuehrte Gruppen-Spieler) und "Dieselbe Person?" bei doppeltem Namen in der Gruppe.
 * Nie wird ungefragt verknuepft oder zusammengefuehrt.
 */
export function PlayerQuestionDialog({ groupId }: Props) {
  const focused = useIsFocused();
  const byGroup = useSyncStore((s) => s.byGroup);
  const syncTick = useSyncTick();
  const [groupNames, setGroupNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [players, setPlayers] = useState<readonly Player[]>([]);
  const [duplicate, setDuplicate] = useState<DuplicateChoice | null>(null);
  /** Zurueckgestellte Duplikat-Fragen (bis zum naechsten Laden des Bildschirms). */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  /** Erzwingt ein Neuladen nach eigener Aktion (offline aendert sich lastSyncAt nicht). */
  const [reloadTick, setReloadTick] = useState(0);

  const question = useMemo(() => {
    const ids = groupId === null ? Object.keys(byGroup) : [groupId];
    for (const id of ids) {
      const q = byGroup[id]?.question ?? null;
      if (q !== null) return { groupId: id, question: q };
    }
    return null;
  }, [byGroup, groupId]);

  // Nur im Fokus und nach einem Abgleich: Namen, lokale Spieler und doppelte Gruppennamen laden.
  useEffect(() => {
    if (!focused) return;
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
      let dup: DuplicateChoice | null = null;
      for (const s of states) {
        if (s.status !== 'shared' || (groupId !== null && s.groupId !== groupId)) continue;
        dup = duplicateChoice(s.groupId, s.playerLinks, localPlayers, skipped);
        if (dup !== null) break;
      }
      setDuplicate(dup);
    })().catch((e: unknown) => console.warn('Spielerfragen nicht lesbar', e));
    return () => {
      cancelled = true;
    };
  }, [focused, syncTick, groupId, skipped, reloadTick]);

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
    return (
      <DuplicateDialog
        key={duplicate.key}
        duplicate={duplicate}
        groupName={groupNames.get(duplicate.groupId) ?? ''}
        onSkip={() => setSkipped((prev) => new Set([...prev, duplicate.key]))}
        onDone={() => {
          setDuplicate(null);
          setReloadTick((n) => n + 1);
        }}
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
      if (isStaleResolveError(e)) {
        // Frage inzwischen erledigt (z. B. auf anderem Weg beantwortet): nur neu abgleichen.
        void useSyncStore
          .getState()
          .syncNow(groupId)
          .catch((err: unknown) => console.warn('Abgleich fehlgeschlagen', err));
      } else {
        setError(linkErrorText(e, t));
      }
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
              maxLength={MAX_TEXT_LENGTH}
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

/**
 * "Dieselbe Person?": Ja = in der Gruppe zusammenfuehren, Nein = einen der beiden umbenennen.
 * Gehoeren die beiden Gruppen-Spieler zu verschiedenen lokalen Spielern, waehlt der Nutzer, wer
 * bleibt bzw. wer umbenannt wird (nie still).
 */
function DuplicateDialog({
  duplicate,
  groupName,
  onSkip,
  onDone,
}: {
  duplicate: DuplicateChoice;
  groupName: string;
  onSkip: () => void;
  /** Nach erfolgreichem Zusammenfuehren/Umbenennen: schliessen und neu laden. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'ask' });
  const [a, b] = duplicate.options;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (e) {
      setError(linkErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  const merge = (keep: DuplicateOption, drop: DuplicateOption) =>
    void run(() => mergeInGroup(duplicate.groupId, keep.groupPlayerId, drop.groupPlayerId));
  const startRename = (o: DuplicateOption) =>
    setStep({ kind: 'rename', groupPlayerId: o.groupPlayerId, name: `${duplicate.name} 2` });

  let body: string;
  let actions: React.ReactNode;
  if (step.kind === 'ask') {
    body = duplicate.sameLocal
      ? t('sync.duplicateBody', { group: groupName, name: duplicate.name })
      : t('sync.duplicateBodyDifferent', {
          group: groupName,
          name: duplicate.name,
          a: a.localName,
          b: b.localName,
        });
    actions = (
      <>
        <Button
          disabled={busy}
          onPress={() => (duplicate.sameLocal ? startRename(b) : setStep({ kind: 'pickRename' }))}
        >
          {t('sync.duplicateRename')}
        </Button>
        <Button
          mode="contained"
          disabled={busy}
          onPress={() => (duplicate.sameLocal ? merge(a, b) : setStep({ kind: 'pickKeep' }))}
        >
          {t('sync.duplicateSame')}
        </Button>
      </>
    );
  } else if (step.kind === 'pickKeep') {
    body = t('sync.duplicateKeepWhich');
    actions = (
      <>
        <Button disabled={busy} onPress={() => merge(a, b)}>
          {t('sync.duplicateKeep', { name: a.localName })}
        </Button>
        <Button disabled={busy} onPress={() => merge(b, a)}>
          {t('sync.duplicateKeep', { name: b.localName })}
        </Button>
      </>
    );
  } else if (step.kind === 'pickRename') {
    body = t('sync.duplicateRenameWhich');
    actions = (
      <>
        <Button disabled={busy} onPress={() => startRename(a)}>
          {t('sync.duplicateRenameOne', { name: a.localName })}
        </Button>
        <Button disabled={busy} onPress={() => startRename(b)}>
          {t('sync.duplicateRenameOne', { name: b.localName })}
        </Button>
      </>
    );
  } else {
    body = t('sync.duplicateRenameLabel');
    const target = step;
    actions = (
      <Button
        mode="contained"
        disabled={busy || target.name.trim() === ''}
        onPress={() =>
          void run(() => renameInGroup(duplicate.groupId, target.groupPlayerId, target.name))
        }
      >
        {t('sync.renameAlsoYes')}
      </Button>
    );
  }

  return (
    <Portal>
      <Dialog visible dismissable={!busy} onDismiss={onSkip}>
        <Dialog.Title>{t('sync.duplicateTitle')}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">{body}</Text>
          {step.kind === 'rename' && (
            <TextInput
              mode="outlined"
              label={t('sync.duplicateRenameLabel')}
              maxLength={MAX_TEXT_LENGTH}
              value={step.name}
              onChangeText={(name) => setStep({ ...step, name })}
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
          {actions}
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
