import { useIsFocused } from '@react-navigation/native';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { ActivityIndicator, Button, Dialog, Portal, Text, useTheme } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import { gameFromPayload, sheetFromPayload } from '@/application/sync/payloads';
import { useSyncStore } from '@/application/sync/syncStore';
import type { OutboxEntry } from '@/data/sync/syncState';
import { formatDateTime } from '@/domain/dateTimeInput';
import { WinnerSide, type Game } from '@/domain/models/game';
import { allGames, type GameSheet } from '@/domain/models/gameSheet';
import { playerDisplayName, type Player } from '@/domain/models/player';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import {
  isStaleResolveError,
  numberTakenText,
  rejectedText,
  saveErrorText,
} from '@/presentation/screens/sync/decisionText';
import { entryBelongsToSheet } from '@/presentation/screens/sync/SheetSyncBar';

type TFunc = (key: string, params?: Record<string, unknown>) => string;

interface Props {
  /** Gruppe, deren Entscheidungen gezeigt werden; `null` = alle Gruppen. */
  readonly groupId: string | null;
  /** Nur Eintraege dieses Bogens (plus Gruppen-/Spieler-Eintraege); `null` = alle. */
  readonly sheetId: string | null;
  /** Jede Aenderung holt zurueckgestellte ("Spaeter") Entscheidungen wieder hervor. */
  readonly wake: number;
  /** "Vorher bearbeiten": Spiel im Bogen bearbeiten (Dialog wird bis dahin zurueckgestellt). */
  readonly onEditGame: (sheetId: string, gameId: string) => void;
}

/** Daten fuer die Anzeige eines Eintrags: Bogen, lokale Spieler, Gruppen- -> lokale Spieler-IDs. */
interface Context {
  readonly sheet: GameSheet | null;
  readonly players: readonly Player[];
  readonly toLocal: ReadonlyMap<string, string>;
}

/**
 * Dialoge zu Ausgangseintraegen, die auf eine Entscheidung warten (Spielnummer vergeben,
 * Versionskonflikt, vom Server abgelehnt). Sichtbar nur, solange der Bildschirm im Fokus ist.
 */
export function DecisionDialogs({ groupId, sheetId, wake, onEditGame }: Props) {
  const focused = useIsFocused();
  const byGroup = useSyncStore((s) => s.byGroup);
  const [snoozed, setSnoozed] = useState<ReadonlySet<string>>(new Set());
  // "Entscheiden" und Rueckkehr auf den Bildschirm holen zurueckgestellte Entscheidungen wieder.
  useEffect(() => {
    if (focused) setSnoozed(new Set());
  }, [wake, focused]);

  const entry = useMemo(() => {
    const groups = groupId === null ? Object.values(byGroup) : [byGroup[groupId]];
    for (const view of groups) {
      // Offene Spielerfrage der Gruppe zuerst (ihr Dialog hat Vorrang).
      if (view?.question != null) continue;
      for (const e of view?.decisions ?? []) {
        if (e.decision === null || snoozed.has(e.id)) continue;
        if (sheetId !== null && !entryBelongsToSheet(e, sheetId) && e.change.sheetId !== null) {
          continue;
        }
        if (sheetId !== null && e.change.kind === 'sheet' && e.change.entityId !== sheetId) continue;
        return e;
      }
    }
    return null;
  }, [byGroup, groupId, sheetId, snoozed]);

  if (!focused || entry === null) return null;
  return (
    <DecisionDialog
      key={entry.id}
      entry={entry}
      onSnooze={() => setSnoozed((prev) => new Set([...prev, entry.id]))}
      onEditGame={(sid, gid) => {
        setSnoozed((prev) => new Set([...prev, entry.id]));
        onEditGame(sid, gid);
      }}
    />
  );
}

function DecisionDialog({
  entry,
  onSnooze,
  onEditGame,
}: {
  entry: OutboxEntry;
  onSnooze: () => void;
  onEditGame: (sheetId: string, gameId: string) => void;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [ctx, setCtx] = useState<Context | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const sheetId = entry.change.kind === 'sheet' ? entry.change.entityId : entry.change.sheetId;
      const [sheet, players, state] = await Promise.all([
        sheetId === null ? null : repositories.gameSheet().load(sheetId),
        repositories.player().loadAll(),
        repositories.syncState().loadGroup(entry.groupId),
      ]);
      const toLocal = new Map(
        Object.entries(state?.playerLinks ?? {}).map(([g, l]) => [g, l.localPlayerId] as const),
      );
      if (!cancelled) setCtx({ sheet, players, toLocal });
    })().catch((e: unknown) => {
      if (!cancelled) setError(saveErrorText(e, t));
    });
    return () => {
      cancelled = true;
    };
  }, [entry, t]);

  /** Fuehrt eine Aufloesung aus; ein inzwischen erledigter Eintrag laedt nur neu (Ruling 31 d). */
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      // Erledigt: offline bleibt die alte Liste stehen, bis ein Abgleich gelingt.
      onSnooze();
    } catch (e) {
      if (isStaleResolveError(e)) {
        onSnooze();
        void useSyncStore
          .getState()
          .syncNow(entry.groupId)
          .catch((err: unknown) => console.warn('Abgleich fehlgeschlagen', err));
      } else {
        setError(saveErrorText(e, t));
      }
    } finally {
      setBusy(false);
    }
  }

  const d = entry.decision!;
  const store = useSyncStore.getState();
  let title: string;
  let body: React.ReactNode = null;
  let actions: React.ReactNode;

  if (d.kind === 'numberTaken') {
    title = t('sync.numberTakenTitle');
    const fivePlayers = ctx?.sheet?.playerIds.length === 5;
    const sittingOut = ctx === null ? null : newSittingOutName(entry, ctx);
    body = <Text variant="bodyMedium">{numberTakenText(entry, sittingOut, t)}</Text>;
    const sheetId = entry.change.sheetId;
    actions = (
      <>
        <Button disabled={busy} onPress={onSnooze}>
          {t('sync.decisionLater')}
        </Button>
        <Button
          disabled={busy}
          onPress={() => void run(() => store.resolveNumberTaken(entry.id, 'discard'))}
        >
          {t('sync.decisionDiscard')}
        </Button>
        {fivePlayers && sheetId !== null && (
          <Button disabled={busy} onPress={() => onEditGame(sheetId, entry.change.entityId)}>
            {t('sync.numberTakenEdit')}
          </Button>
        )}
        <Button
          mode="contained"
          disabled={busy}
          onPress={() => void run(() => store.resolveNumberTaken(entry.id, 'append'))}
        >
          {t('sync.numberTakenAppend', { next: d.currentGameNumber })}
        </Button>
      </>
    );
  } else if (d.kind === 'versionConflict') {
    title = t('sync.versionConflictTitle');
    body =
      ctx === null ? (
        <ActivityIndicator />
      ) : (
        <View style={{ gap: 8 }}>
          <Text variant="bodyMedium">{conflictIntro(entry, ctx, t)}</Text>
          <Text variant="labelLarge">{t('sync.versionConflictMine')}</Text>
          <Text variant="bodyMedium">{mineSummary(entry, ctx, t)}</Text>
          <Text variant="labelLarge">{t('sync.versionConflictServer')}</Text>
          <Text variant="bodyMedium">{serverSummary(entry, ctx, t)}</Text>
          <Text variant="bodySmall">{t('sync.versionConflictTakeServerHint')}</Text>
        </View>
      );
    actions = (
      <>
        <Button disabled={busy} onPress={onSnooze}>
          {t('sync.decisionLater')}
        </Button>
        <Button
          disabled={busy}
          onPress={() => void run(() => store.resolveVersionConflict(entry.id, 'takeServer'))}
        >
          {t('sync.versionConflictTakeServer')}
        </Button>
        <Button
          mode="contained"
          disabled={busy}
          onPress={() => void run(() => store.resolveVersionConflict(entry.id, 'resend'))}
        >
          {t('sync.versionConflictResend')}
        </Button>
      </>
    );
  } else {
    title = t('sync.rejectedTitle');
    body = <Text variant="bodyMedium">{rejectedText(entry, t)}</Text>;
    actions = (
      <>
        <Button disabled={busy} onPress={onSnooze}>
          {t('sync.decisionLater')}
        </Button>
        <Button
          mode="contained"
          disabled={busy}
          onPress={() => void run(() => store.resolveRejected(entry.id))}
        >
          {t('sync.decisionDiscard')}
        </Button>
      </>
    );
  }

  return (
    <Portal>
      <Dialog visible dismissable={!busy} onDismiss={onSnooze}>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          {body}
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

function nameOf(ctx: Context, id: string): string {
  const p = ctx.players.find((x) => x.id === id);
  return p === undefined ? '?' : playerDisplayName(p);
}

/**
 * 5 Spieler: wer an der neuen Position laut Reihenfolge aussetzen muesste, wenn das vom
 * eingetragenen Aussetzer abweicht; sonst null.
 */
function newSittingOutName(entry: OutboxEntry, ctx: Context): string | null {
  const sheet = ctx.sheet;
  if (sheet === null || sheet.playerIds.length !== 5 || entry.decision?.kind !== 'numberTaken') {
    return null;
  }
  const next = entry.decision.currentGameNumber;
  const expected = sheet.playerIds[(next - 1) % sheet.playerIds.length];
  const game = [...allGames(sheet)].find((g) => g.id === entry.change.entityId);
  if (expected === undefined || game === undefined || game.sittingOutPlayerId === expected) {
    return null;
  }
  return nameOf(ctx, expected);
}

function localGame(entry: OutboxEntry, ctx: Context): { game: Game; n: number } | null {
  if (ctx.sheet === null) return null;
  const games = [...allGames(ctx.sheet)];
  const i = games.findIndex((g) => g.id === entry.change.entityId);
  return i < 0 ? null : { game: games[i]!, n: i + 1 };
}

function conflictIntro(entry: OutboxEntry, ctx: Context, t: TFunc): string {
  if (entry.change.kind === 'sheet') return t('sync.versionConflictSheet');
  const local = localGame(entry, ctx);
  return local === null
    ? t('sync.versionConflictGameUnknown')
    : t('sync.versionConflictGame', { n: local.n });
}

function gameSummary(game: Game, ctx: Context, t: TFunc): string {
  const names = (ids: readonly string[]) => ids.map((id) => nameOf(ctx, id)).join(' & ');
  return t('sync.summaryGame', {
    re: names(game.rePlayerIds),
    contra: names(game.contraPlayerIds),
    winner: game.winner === WinnerSide.re ? t('sheet.reLabel') : t('sheet.kontraWinner'),
  });
}

function sheetSummary(sheet: GameSheet, ctx: Context, t: TFunc): string {
  return t('sync.summarySheet', {
    title: sheet.title ?? t('sheet.titleFallback'),
    date: formatDateTime(sheet.playedAt),
    players: sheet.playerIds.map((id) => nameOf(ctx, id)).join(', '),
  });
}

/** Eigener Stand aus dem Ausgangseintrag (Spieler-IDs in lokale uebersetzt). */
function mineSummary(entry: OutboxEntry, ctx: Context, t: TFunc): string {
  const c = entry.change;
  if (c.deleted) return t('sync.versionConflictDeleted');
  try {
    if (c.kind === 'game') return gameSummary(gameFromPayload(c.entityId, c.payload, ctx.toLocal), ctx, t);
    if (c.kind === 'sheet') {
      return sheetSummary(sheetFromPayload(c.entityId, entry.groupId, c.payload, ctx.toLocal, []), ctx, t);
    }
  } catch {
    // Unlesbarer Payload: nur Rohhinweis.
  }
  return '?';
}

/** Server-Stand = lokaler Stand nach dem letzten Abgleich (empfangene Aenderung ist uebernommen). */
function serverSummary(entry: OutboxEntry, ctx: Context, t: TFunc): string {
  if (entry.change.kind === 'sheet') {
    return ctx.sheet === null ? t('sync.versionConflictDeleted') : sheetSummary(ctx.sheet, ctx, t);
  }
  const local = localGame(entry, ctx);
  return local === null ? t('sync.versionConflictDeleted') : gameSummary(local.game, ctx, t);
}
