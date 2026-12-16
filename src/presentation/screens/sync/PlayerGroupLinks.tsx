import { useCallback, useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { ActivityIndicator, Button, Dialog, List, Portal, Text, useTheme } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import {
  groupsOfPlayers,
  linkPlayer,
  LocalPlayerLinkedError,
  MergeConflictError,
  renameInGroup,
  unlinkPlayer,
  type PlayerGroupInfo,
} from '@/application/sync/groupPlayers';
import { NameTakenError } from '@/application/sync/syncingRepositories';
import type { SharedGroupState } from '@/data/sync/syncState';
import { playerDisplayName, type Player } from '@/domain/models/player';
import { useSyncTick } from '@/presentation/hooks/useSyncTick';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { saveErrorText } from '@/presentation/screens/sync/decisionText';

type TFunc = (key: string, params?: Record<string, unknown>) => string;

/** Geteilte Gruppe mit lokalem Namen. */
export interface SharedGroup {
  readonly groupId: string;
  readonly name: string;
  readonly state: SharedGroupState;
}

/** Verknuepfung eines lokalen Spielers in einer geteilten Gruppe. */
export interface PlayerLinkRef {
  readonly groupId: string;
  readonly groupName: string;
  readonly groupPlayerId: string;
  /** Name des Spielers in der Gruppe. */
  readonly nameInGroup: string;
}

/** Aktive (nicht aliasierte) Verknuepfungen eines lokalen Spielers in geteilten Gruppen. */
export function linksOfPlayer(shared: readonly SharedGroup[], localPlayerId: string): PlayerLinkRef[] {
  const out: PlayerLinkRef[] = [];
  for (const g of shared) {
    for (const [id, l] of Object.entries(g.state.playerLinks)) {
      if (l.aliasOf === undefined && l.localPlayerId === localPlayerId) {
        out.push({ groupId: g.groupId, groupName: g.name, groupPlayerId: id, nameInGroup: l.groupName });
      }
    }
  }
  return out;
}

/** "Gruppen: Stammtisch (geteilt, als „Tom“), Urlaub" bzw. null ohne Gruppen. */
export function playerGroupsLine(infos: readonly PlayerGroupInfo[], t: TFunc): string | null {
  if (infos.length === 0) return null;
  const list = infos
    .map((g) =>
      !g.shared
        ? g.name
        : g.groupName === null
          ? t('sync.playersGroupSharedPlain', { name: g.name })
          : t('sync.playersGroupShared', { name: g.name, groupName: g.groupName }),
    )
    .join(', ');
  return t('sync.playersGroups', { list });
}

/**
 * Gruppen je Spieler und geteilte Gruppen; alles aus einem Laden, neu nur nach einem erfolgreichen
 * Abgleich oder geaenderten Boegen.
 */
export function usePlayerGroups(players: readonly Player[]) {
  const syncTick = useSyncTick();
  const [groupsByPlayer, setGroupsByPlayer] = useState<Record<string, PlayerGroupInfo[]>>({});
  const [shared, setShared] = useState<readonly SharedGroup[]>([]);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [states, groups, infos] = await Promise.all([
        repositories.syncState().loadAllGroups(),
        repositories.sheetGroup().loadAll(),
        groupsOfPlayers(players.map((p) => p.id)),
      ]);
      if (cancelled) return;
      const names = new Map(groups.map((g) => [g.id, g.name]));
      setShared(
        states
          .filter((s) => s.status === 'shared')
          .map((s) => ({ groupId: s.groupId, name: names.get(s.groupId) ?? s.groupId, state: s })),
      );
      setGroupsByPlayer(Object.fromEntries(infos));
    })().catch((e: unknown) => console.warn('Gruppen der Spieler nicht lesbar', e));
    return () => {
      cancelled = true;
    };
  }, [players, syncTick, tick]);

  return { groupsByPlayer, shared, reload };
}

/** Fehlertext fuer Verknuepfen, Loesen, Zusammenfuehren und Umbenennen in der Gruppe. */
export function linkErrorText(e: unknown, t: TFunc): string {
  if (e instanceof LocalPlayerLinkedError) return t('sync.errLocalLinked');
  if (e instanceof MergeConflictError) return t('sync.errMergeConflict');
  if (e instanceof NameTakenError) return t('sync.nameInGroupTaken');
  return saveErrorText(e, t);
}

/** Gemeinsamer Rahmen der Verknuepfungs-Dialoge: Liste waehlbarer Eintraege, Fehler, Abbrechen. */
function ChoiceDialog({
  title,
  hint,
  emptyText,
  items,
  onDone,
}: {
  title: string;
  hint: string;
  emptyText: string;
  items: { key: string; title: string; description?: string; run: () => Promise<unknown> }[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function choose(run: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await run();
      onDone();
    } catch (e) {
      setError(linkErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <Dialog visible dismissable={!busy} onDismiss={onDone}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.ScrollArea style={{ maxHeight: 360, paddingHorizontal: 0 }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 24, gap: 8 }}>
            <Text variant="bodyMedium">{hint}</Text>
            {items.length === 0 && <Text variant="bodyMedium">{emptyText}</Text>}
            {items.map((it) => (
              <List.Item
                key={it.key}
                title={it.title}
                description={it.description}
                disabled={busy}
                onPress={() => void choose(it.run)}
              />
            ))}
            {busy && <ActivityIndicator />}
            {error !== null && (
              <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
                {error}
              </Text>
            )}
          </ScrollView>
        </Dialog.ScrollArea>
        <Dialog.Actions>
          <Button disabled={busy} onPress={onDone}>
            {t('common.cancel')}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}

/**
 * "Mit Gruppen-Spieler verknuepfen": waehlt einen Gruppen-Spieler einer geteilten Gruppe, in der
 * `player` noch nicht verknuepft ist; dessen Spiele gehoeren danach lokal zu `player`.
 */
export function LinkPlayerDialog({
  player,
  shared,
  players,
  onDone,
}: {
  player: Player;
  shared: readonly SharedGroup[];
  players: readonly Player[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const localName = (id: string) => {
    const p = players.find((x) => x.id === id);
    return p === undefined ? '?' : playerDisplayName(p);
  };
  const items = shared
    .filter((g) => linksOfPlayer([g], player.id).length === 0)
    .flatMap((g) =>
      Object.entries(g.state.playerLinks)
        .filter(([, l]) => l.aliasOf === undefined)
        .map(([gpId, l]) => ({
          key: `${g.groupId}:${gpId}`,
          title: `${g.name}: ${l.groupName}`,
          description: t('sync.linkCurrentLocal', { name: localName(l.localPlayerId) }),
          run: () => linkPlayer(g.groupId, gpId, player.id),
        })),
    );
  return (
    <ChoiceDialog
      title={t('sync.linkTitle')}
      hint={t('sync.linkHint', { name: playerDisplayName(player) })}
      emptyText={t('sync.linkNoCandidates')}
      items={items}
      onDone={onDone}
    />
  );
}

/** "Verknuepfung loesen": der Gruppen-Spieler bekommt einen neuen lokalen Spieler. */
export function UnlinkPlayerDialog({
  player,
  shared,
  onDone,
}: {
  player: Player;
  shared: readonly SharedGroup[];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const items = linksOfPlayer(shared, player.id).map((l) => ({
    key: `${l.groupId}:${l.groupPlayerId}`,
    title: t('sync.playersGroupShared', { name: l.groupName, groupName: l.nameInGroup }),
    run: () => unlinkPlayer(l.groupId, l.groupPlayerId),
  }));
  return (
    <ChoiceDialog
      title={t('sync.unlinkTitle')}
      hint={t('sync.unlinkHint')}
      emptyText={t('sync.linkNoCandidates')}
      items={items}
      onDone={onDone}
    />
  );
}

/**
 * Nach lokalem Umbenennen (Entscheidung 1a): fragt je verknuepfter Gruppe "Auch in <Gruppe>
 * umbenennen?"; ein dort vergebener Name wird gemeldet und die Gruppe kann uebersprungen werden.
 */
export function RenameInGroupsDialog({
  queue,
  newName,
  onDone,
}: {
  queue: readonly PlayerLinkRef[];
  newName: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = queue[index];

  useEffect(() => {
    if (current === undefined) onDone();
  }, [current, onDone]);
  if (current === undefined) return null;

  const next = () => {
    setError(null);
    setIndex((i) => i + 1);
  };

  async function rename() {
    if (current === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await renameInGroup(current.groupId, current.groupPlayerId, newName);
      next();
    } catch (e) {
      setError(e instanceof NameTakenError ? t('sync.nameInGroupTaken') : saveErrorText(e, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Portal>
      <Dialog visible dismissable={false}>
        <Dialog.Title>{t('sync.renameAlsoTitle')}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">
            {t('sync.renameAlsoBody', { group: current.groupName, old: current.nameInGroup })}
          </Text>
          {busy && <ActivityIndicator />}
          {error !== null && (
            <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
              {error}
            </Text>
          )}
        </Dialog.Content>
        <Dialog.Actions>
          <Button disabled={busy} onPress={next}>
            {t('sync.renameAlsoNo')}
          </Button>
          <Button mode="contained" disabled={busy} onPress={() => void rename()}>
            {t('sync.renameAlsoYes')}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
