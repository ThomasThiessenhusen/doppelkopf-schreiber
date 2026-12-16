import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

import type { RootStackParamList } from '@/navigation/types';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { ScrollView, View } from 'react-native';
import {
  Button,
  Card,
  Chip,
  Dialog,
  Icon,
  Menu,
  Portal,
  Text,
  useTheme,
} from 'react-native-paper';

import { createGame, type Game, WinnerSide } from '@/domain/models/game';
import {
  allGames,
  type GameSheet,
  nextSittingOutPlayerId,
  replaceGame,
  sheetWithGame,
} from '@/domain/models/gameSheet';
import { type ScoreFlag, FlagTarget } from '@/domain/models/scoreFlag';
import { appSettingsFallback } from '@/domain/models/appSettings';
import { BockLevel, bockLevelBonus } from '@/domain/scoring/bockLevel';
import { effectiveStackingMode, isTrigger, resolveBock } from '@/domain/scoring/bockResolver';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { scoreFor } from '@/domain/scoring/scoreCalculator';
import { FLAG_REQUIRES, flagByCode } from '@/domain/scoring/scoringRules';
import { enabledSpecialPoints, specialPointCodes } from '@/domain/scoring/specialPoints';
import { usePlayerListStore } from '@/application/stores/playerListStore';
import { useSettingsStore } from '@/application/stores/settingsStore';
import { useSheetStore } from '@/application/stores/sheetStore';
import { repositories } from '@/application/stores/repositories';
import { canAddGame } from '@/application/sync/syncingRepositories';
import { saveErrorText } from '@/presentation/screens/sync/decisionText';
import { useGroupSync } from '@/presentation/hooks/useGroupSync';
import { createPlayerLookup, resolveSheetPlayers } from '@/domain/models/playerLookup';
import { playerDisplayName } from '@/domain/models/player';
import { FlagChip } from '@/presentation/widgets/FlagChip';
import { TeamPicker } from '@/presentation/widgets/TeamPicker';
import {
  announcementLabel,
  contraAnnouncementCodes,
  doppelkopfSpec,
  fuchsSpec,
  levelCodes,
  reAnnouncementCodes,
  stepsPerSide,
  type AnnouncementSide,
  type StackingCounterSpec,
  visibleSpecialPointKinds,
} from '@/presentation/screens/addGame/flagSpecs';
import {
  flagImplications,
  isFlagBlockedByConflict,
  mutuallyExclusiveCounterparts,
} from '@/presentation/screens/addGame/flagConflicts';
import { createSubmitGuard } from '@/presentation/screens/addGame/submitGuard';

export interface AddGameScreenProps {
  sheetId: string;
  /** Wenn gesetzt: Edit-Modus auf bestehendem Spiel. */
  gameId?: string;
}

export function AddGameScreen({ sheetId, gameId }: AddGameScreenProps) {
  const { t } = useTranslation();
  const state = useSheetStore((s) => s.state);
  const load = useSheetStore((s) => s.load);

  useEffect(() => {
    void load(sheetId);
  }, [load, sheetId]);

  if (state.status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Text>{t('common.loading')}</Text>
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <View style={{ flex: 1, padding: 24, justifyContent: 'center' }}>
        <Text>
          {t('common.errorLoading')}: {state.error.message}
        </Text>
      </View>
    );
  }
  return <Loaded sheet={state.value} gameId={gameId} />;
}

function Loaded({ sheet, gameId }: { sheet: GameSheet; gameId?: string }) {
  const { t } = useTranslation();

  function buildLevelChipLabel(count: number): string {
    if (count === 1) return t('addGame.levelChip_one', { count });
    if (count === 2) return t('addGame.levelChip_two', { count });
    if (count === 3) return t('addGame.levelChip_three', { count });
    if (count === 4) return t('addGame.levelChip_four', { count });
    return t('addGame.levelChipBase');
  }

  function buildAnnouncementChipLabel(count: number, side: AnnouncementSide): string {
    const spec = announcementLabel(count, side);
    return t(spec.key, { count: spec.count });
  }

  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const theme = useTheme();
  const addGame = useSheetStore((s) => s.addGame);
  const updateGame = useSheetStore((s) => s.updateGame);
  const deleteGame = useSheetStore((s) => s.deleteGame);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Ruling 32 (5): ein zweiter Tipp waehrend des Speicherns legt kein zweites Spiel an.
  const submitGuard = useRef(createSubmitGuard()).current;
  const [submitting, setSubmitting] = useState(false);
  // Der Bogen bleibt waehrend der Eingabe "offen" (3-s-Takt seiner Gruppe).
  useGroupSync(sheet.groupId, 'sheetOpen');

  // Geteilte Gruppe: Spiel-Grenze des Servers; ein neues Spiel mit vergebener Nummer darf vor der
  // Entscheidung noch den Aussetzer wechseln ("Vorher bearbeiten").
  const [groupShared, setGroupShared] = useState(false);
  const [numberTakenIds, setNumberTakenIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    const groupId = sheet.groupId;
    if (groupId === null) return;
    void (async () => {
      const state = await repositories.syncState().loadGroup(groupId);
      const shared = state !== null && state.status === 'shared';
      const outbox = shared ? await repositories.syncState().loadOutbox(groupId) : [];
      if (cancelled) return;
      setGroupShared(shared);
      setNumberTakenIds(
        new Set(
          outbox
            .filter((e) => e.change.kind === 'game' && e.decision?.kind === 'numberTaken')
            .map((e) => e.change.entityId),
        ),
      );
    })().catch((e: unknown) => console.warn('Sync-Zustand nicht lesbar', e));
    return () => {
      cancelled = true;
    };
  }, [sheet.groupId]);

  const settingsState = useSettingsStore((s) => s.state);
  const loadSettings = useSettingsStore((s) => s.load);
  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const pool = usePlayerListStore((s) => s.players);
  const refreshPool = usePlayerListStore((s) => s.refresh);
  useEffect(() => {
    void refreshPool();
  }, [refreshPool]);

  const lookup = useMemo(() => createPlayerLookup(pool), [pool]);
  const players = useMemo(() => resolveSheetPlayers(sheet, lookup), [sheet, lookup]);

  const existing = useMemo<Game | null>(() => {
    if (gameId === undefined) return null;
    for (const g of allGames(sheet)) {
      if (g.id === gameId) return g;
    }
    return null;
  }, [sheet, gameId]);

  const [sittingOutId, setSittingOutId] = useState<string | null>(() => {
    if (existing !== null) {
      return existing.sittingOutPlayerId;
    }
    return nextSittingOutPlayerId(sheet);
  });

  const [rePlayerIds, setRePlayerIds] = useState<Set<string>>(
    () => new Set(existing?.rePlayerIds ?? []),
  );
  // `null` = bei einem neuen Spiel noch nicht gewaehlt; Berechnungen nehmen dann Re als Platzhalter.
  const [winnerChoice, setWinnerChoice] = useState<WinnerSide | null>(existing?.winner ?? null);
  const winner = winnerChoice ?? WinnerSide.re;
  const [winnerMenuOpen, setWinnerMenuOpen] = useState(false);
  const [selectedFlags, setSelectedFlags] = useState<Set<string>>(
    () => new Set(existing?.flagCodes ?? []),
  );
  const [triggersManualBock, setTriggersManualBock] = useState<boolean>(
    existing?.triggersManualBock ?? false,
  );

  const isSolo = rePlayerIds.size === 1;
  const activePlayers = players.filter((p) => p.id !== sittingOutId);
  const activeIds = new Set(activePlayers.map((p) => p.id));
  const limitReached = existing === null && !canAddGame(sheet, groupShared);
  const sittingOutEditable = existing === null || numberTakenIds.has(existing.id);
  const canSubmit =
    !limitReached &&
    winnerChoice !== null &&
    (rePlayerIds.size === 1 || rePlayerIds.size === 2) &&
    [...rePlayerIds].every((id) => activeIds.has(id));

  const settings = settingsState.status === 'data' ? settingsState.value : appSettingsFallback;
  const mode = effectiveStackingMode(sheet, settings.defaultStackingMode);

  const { currentBockLevel } = useMemo(() => {
    const previewGame = createGame({
      rePlayerIds: isSolo ? ['re1'] : ['re1', 're2'],
      contraPlayerIds: isSolo ? ['c1', 'c2', 'c3'] : ['c1', 'c2'],
      winner,
      flagCodes: [...selectedFlags],
      isSolo,
      triggersManualBock,
    });
    const virtualSheet =
      existing === null
        ? sheetWithGame(sheet, previewGame)
        : replaceGame(sheet, {
            ...existing,
            flagCodes: [...selectedFlags],
            winner,
            isSolo,
            triggersManualBock,
          });
    const levels = resolveBock(virtualSheet, mode);
    const targetId = existing?.id ?? previewGame.id;
    return { currentBockLevel: levels.get(targetId) ?? BockLevel.none };
  }, [sheet, existing, isSolo, winner, selectedFlags, triggersManualBock, mode]);

  const triggersBock = useMemo(
    () =>
      winnerChoice === null
        ? triggersManualBock
        : isTrigger(
            createGame({
              rePlayerIds: isSolo ? ['re1'] : ['re1', 're2'],
              contraPlayerIds: isSolo ? ['c1', 'c2', 'c3'] : ['c1', 'c2'],
              winner,
              flagCodes: [...selectedFlags],
              isSolo,
              triggersManualBock,
            }),
          ),
    [isSolo, winner, winnerChoice, selectedFlags, triggersManualBock],
  );

  const reCount = rePlayerIds.size;
  const teamSummary =
    reCount === 1 || reCount === 2
      ? t('teamPicker.summary', {
          mode: reCount === 1 ? t('teamPicker.modeSolo') : t('teamPicker.modeNormal'),
          names: activePlayers
            .filter((p) => !rePlayerIds.has(p.id))
            .map(playerDisplayName)
            .join(' & '),
        })
      : null;

  const preview = useMemo(() => {
    return scoreFor(
      createGame({
        rePlayerIds: isSolo ? ['re1'] : ['re1', 're2'],
        contraPlayerIds: isSolo ? ['c1', 'c2', 'c3'] : ['c1', 'c2'],
        winner,
        flagCodes: [...selectedFlags],
        isSolo,
      }),
      currentBockLevel,
    );
  }, [isSolo, winner, selectedFlags, currentBockLevel]);

  const enabledKinds = useMemo(
    () => visibleSpecialPointKinds(enabledSpecialPoints(sheet, settings.disabledSpecialPoints)),
    [sheet, settings.disabledSpecialPoints],
  );

  /** Chips der sichtbaren Sonderpunkt-Sorten einer Seite, in verbindlicher Reihenfolge. */
  function specialPointChips(re: boolean): React.ReactNode[] {
    const sideWins = winner === (re ? WinnerSide.re : WinnerSide.contra);
    const side = re ? 're' : 'contra';
    return enabledKinds.map((kind) => {
      if (kind === 'doppelkopf' || kind === 'fuchsGefangen') {
        const spec = kind === 'doppelkopf' ? doppelkopfSpec : fuchsSpec;
        return (
          <StackingCounterChip
            key={`${side}-${kind}`}
            label={t(spec.labelKey)}
            count={stackingCount(spec, re)}
            sign={sideWins ? 1 : -1}
            onTap={() => cycleStacking(spec, re)}
          />
        );
      }
      const code = specialPointCodes(kind)[side][0];
      const f = code === undefined ? null : flagByCode(code);
      if (f === null) return null;
      return (
        <FlagChip
          key={f.code}
          flag={f}
          selected={selectedFlags.has(f.code)}
          displayedValue={displayedValue(f)}
          enabled={!isFlagBlockedByConflict(f, selectedFlags)}
          onChanged={(sel) => onFlagToggled(f, sel)}
        />
      );
    });
  }

  function announcementCount(re: boolean): number {
    const codes = re ? reAnnouncementCodes : contraAnnouncementCodes;
    let count = 0;
    for (const c of codes) if (selectedFlags.has(c)) count++;
    return count;
  }

  function cycleAnnouncement(re: boolean) {
    const codes = re ? reAnnouncementCodes : contraAnnouncementCodes;
    const count = announcementCount(re);
    const next = count >= codes.length ? 0 : count + 1;
    setSelectedFlags((prev) => {
      const set = new Set(prev);
      for (const c of codes) set.delete(c);
      for (let i = 0; i < next; i++) set.add(codes[i]!);
      // Ohne Ansage entfallen davon abhaengige Flags (z. B. "In the dark").
      for (const [dependent, required] of FLAG_REQUIRES) {
        if (!set.has(required)) set.delete(dependent);
      }
      return set;
    });
  }

  function levelCount(): number {
    let count = 0;
    for (const c of levelCodes) if (selectedFlags.has(c)) count++;
    return count;
  }

  function cycleLevel() {
    const count = levelCount();
    const next = count >= levelCodes.length ? 0 : count + 1;
    setSelectedFlags((prev) => {
      const set = new Set(prev);
      for (const c of levelCodes) set.delete(c);
      for (let i = 0; i < next; i++) set.add(levelCodes[i]!);
      return set;
    });
  }

  function stackingCount(spec: StackingCounterSpec, re: boolean): number {
    const codes = re ? spec.reCodes : spec.contraCodes;
    let count = 0;
    for (const c of codes) if (selectedFlags.has(c)) count++;
    return count;
  }

  function cycleStacking(spec: StackingCounterSpec, re: boolean) {
    const codes = re ? spec.reCodes : spec.contraCodes;
    const count = stackingCount(spec, re);
    const otherCount = stackingCount(spec, !re);
    setSelectedFlags((prev) => {
      const set = new Set(prev);
      if (count < stepsPerSide(spec)) {
        if (otherCount + count + 1 <= spec.maxTotal) {
          set.add(codes[count]!);
        } else {
          for (const c of codes) set.delete(c);
        }
      } else {
        for (const c of codes) set.delete(c);
      }
      return set;
    });
  }

  function onFlagToggled(f: ScoreFlag, selected: boolean) {
    setSelectedFlags((prev) => {
      const set = new Set(prev);
      if (selected) {
        set.add(f.code);
        const implied = flagImplications.get(f.code);
        if (implied !== undefined) for (const c of implied) set.add(c);
        const counterpart = mutuallyExclusiveCounterparts.get(f.code);
        if (counterpart !== undefined) set.delete(counterpart);
      } else {
        set.delete(f.code);
        for (const [code, implied] of flagImplications) {
          if (implied.includes(f.code)) set.delete(code);
        }
      }
      return set;
    });
  }

  async function submit() {
    const reIds: string[] = [];
    const contraIds: string[] = [];
    for (const id of activeIds) {
      if (rePlayerIds.has(id)) reIds.push(id);
      else contraIds.push(id);
    }
    if (existing === null) {
      const game = createGame({
        rePlayerIds: reIds,
        contraPlayerIds: contraIds,
        winner,
        flagCodes: [...selectedFlags],
        sittingOutPlayerId: sittingOutId,
        isSolo,
        triggersManualBock,
      });
      try {
        await addGame(game);
      } catch (e) {
        setSubmitError(saveErrorText(e, t));
        return;
      }
    } else {
      const updated: Game = {
        ...existing,
        rePlayerIds: reIds,
        contraPlayerIds: contraIds,
        winner,
        flagCodes: [...selectedFlags],
        isSolo,
        triggersManualBock,
        sittingOutPlayerId: sittingOutId,
      };
      try {
        await updateGame(updated);
      } catch (e) {
        setSubmitError(saveErrorText(e, t));
        return;
      }
    }
    navigation.goBack();
  }

  function displayedValue(f: ScoreFlag): number {
    switch (f.target) {
      case FlagTarget.reSide:
        return winner === WinnerSide.re ? f.value : -f.value;
      case FlagTarget.contraSide:
        return winner === WinnerSide.contra ? f.value : -f.value;
      case FlagTarget.winner:
      case FlagTarget.loser:
        return f.value;
    }
  }

  /** Gemeinsame Optik der Bock-Chips: aktiv = farbig hinterlegt, sonst umrandet und grau. */
  function bockChipProps(active: boolean) {
    return {
      mode: active ? ('flat' as const) : ('outlined' as const),
      style: active ? { backgroundColor: theme.colors.tertiaryContainer } : undefined,
      textStyle: active
        ? { color: theme.colors.onTertiaryContainer, fontWeight: '600' as const }
        : { color: theme.colors.onSurfaceVariant },
    };
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 8 }}>
      <TeamPicker
        players={players}
        sittingOutPlayerId={sittingOutId}
        selectedRePlayerIds={rePlayerIds}
        onChanged={(next) => setRePlayerIds(next)}
        onSittingOutChanged={
          sittingOutEditable
            ? (p) => {
                setSittingOutId(p.id);
                setRePlayerIds((prev) => {
                  const set = new Set(prev);
                  set.delete(p.id);
                  return set;
                });
              }
            : undefined
        }
      />

      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          justifyContent: 'flex-start',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {/* Ungewaehlt: Menue zur Auswahl; danach schaltet ein Tipp zwischen den Gewinnern um. */}
        <Menu
          visible={winnerMenuOpen}
          onDismiss={() => setWinnerMenuOpen(false)}
          anchor={
            <Chip
              icon="trophy-outline"
              showSelectedCheck={false}
              mode={winnerChoice === null ? 'outlined' : 'flat'}
              textStyle={
                winnerChoice === null ? { color: theme.colors.onSurfaceVariant } : undefined
              }
              onPress={() =>
                winnerChoice === null
                  ? setWinnerMenuOpen(true)
                  : setWinnerChoice(
                      winnerChoice === WinnerSide.re ? WinnerSide.contra : WinnerSide.re,
                    )
              }
            >
              {winnerChoice === null
                ? t('addGame.winnerUnset')
                : winnerChoice === WinnerSide.contra
                  ? t('addGame.winnerKontra')
                  : isSolo
                    ? t('addGame.winnerSoloRe')
                    : t('addGame.winnerRe')}
            </Chip>
          }
        >
          <Menu.Item
            title={isSolo ? t('addGame.winnerSoloRe') : t('addGame.winnerRe')}
            onPress={() => {
              setWinnerMenuOpen(false);
              setWinnerChoice(WinnerSide.re);
            }}
          />
          <Menu.Item
            title={t('addGame.winnerKontra')}
            onPress={() => {
              setWinnerMenuOpen(false);
              setWinnerChoice(WinnerSide.contra);
            }}
          />
        </Menu>
        <Chip selected={levelCount() > 0} showSelectedCheck={false} onPress={() => cycleLevel()}>
          {buildLevelChipLabel(levelCount())}
        </Chip>
        {/* Nur Anzeige (kein onPress): Bock-Niveau dieses Spiels, automatisch berechnet. */}
        <Chip
          mode={currentBockLevel === BockLevel.none ? 'outlined' : 'flat'}
          style={
            currentBockLevel === BockLevel.none
              ? undefined
              : { backgroundColor: theme.colors.tertiaryContainer }
          }
          textStyle={
            currentBockLevel === BockLevel.none
              ? { color: theme.colors.onSurfaceVariant }
              : { color: theme.colors.onTertiaryContainer, fontWeight: '600' }
          }
        >
          {currentBockLevel === BockLevel.none
            ? t('addGame.bockNone')
            : t('addGame.bockActive', { bonus: bockLevelBonus(currentBockLevel) })}
        </Chip>
      </View>

      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1, gap: 6 }}>
          <Text variant="bodyMedium" style={{ fontWeight: '600' }}>
            {t('addGame.rePoints')}
          </Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Chip
              selected={announcementCount(true) > 0}
              showSelectedCheck={false}
              onPress={() => cycleAnnouncement(true)}
            >
              {buildAnnouncementChipLabel(announcementCount(true), 're')}
            </Chip>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {specialPointChips(true)}
          </View>
        </View>
        <View style={{ flex: 1, gap: 6 }}>
          <Text variant="bodyMedium" style={{ fontWeight: '600' }}>
            {t('addGame.kontraPoints')}
          </Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Chip
              selected={announcementCount(false) > 0}
              showSelectedCheck={false}
              onPress={() => cycleAnnouncement(false)}
            >
              {buildAnnouncementChipLabel(announcementCount(false), 'contra')}
            </Chip>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {specialPointChips(false)}
          </View>
        </View>
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Card mode="contained" style={{ flex: 1, backgroundColor: theme.colors.primaryContainer }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 }}>
            <Icon
              source="calculator-variant-outline"
              size={20}
              color={theme.colors.onPrimaryContainer}
            />
            <Text
              variant="labelLarge"
              style={{
                color: theme.colors.onPrimaryContainer,
                fontWeight: '600',
                flex: 1,
                fontVariant: ['tabular-nums'],
              }}
            >
              {winnerChoice === null ? '–' : previewText(t, preview, isSolo)}
            </Text>
          </View>
        </Card>
        {teamSummary !== null && (
          <Text variant="bodySmall" style={{ flex: 1, textAlign: 'right' }}>
            {teamSummary}
          </Text>
        )}
      </View>

      {mode !== BockStackingMode.off && (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {/* Nur Anzeige (kein onPress): loest dieses Spiel eine neue Bockrunde aus? */}
          <Chip {...bockChipProps(triggersBock)}>
            {triggersBock ? t('addGame.triggersBock') : t('addGame.triggersNoBock')}
          </Chip>
          {/* Schaltet "Bockrunde erzwingen" an/aus; Haken = an. */}
          <Chip
            {...bockChipProps(triggersManualBock)}
            selected={triggersManualBock}
            showSelectedCheck
            onPress={() => setTriggersManualBock(!triggersManualBock)}
          >
            {t('addGame.manualBockTitle')}
          </Chip>
        </View>
      )}

      {winnerChoice === null && <Text variant="bodySmall">{t('addGame.winnerRequired')}</Text>}
      {limitReached && (
        <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
          {t('sync.gameLimitReached')}
        </Text>
      )}
      {submitError !== null && (
        <Text variant="bodyMedium" style={{ color: theme.colors.error }}>
          {submitError}
        </Text>
      )}

      <Button
        mode="contained"
        icon="check"
        disabled={!canSubmit || submitting}
        onPress={() =>
          void submitGuard(async () => {
            setSubmitting(true);
            try {
              await submit();
            } finally {
              setSubmitting(false);
            }
          })
        }
      >
        {existing === null ? t('addGame.submitNew') : t('addGame.submitEdit')}
      </Button>

      {existing !== null && (
        <Button
          mode="outlined"
          icon="delete-outline"
          textColor={theme.colors.error}
          onPress={() => setDeleteOpen(true)}
        >
          {t('addGame.deleteGame')}
        </Button>
      )}

      <Portal>
        <Dialog visible={deleteOpen} onDismiss={() => setDeleteOpen(false)}>
          <Dialog.Title>{t('sheet.deleteGameTitle')}</Dialog.Title>
          <Dialog.Actions>
            <Button onPress={() => setDeleteOpen(false)}>{t('common.cancel')}</Button>
            <Button
              mode="contained-tonal"
              onPress={() => {
                setDeleteOpen(false);
                if (existing !== null) {
                  void (async () => {
                    try {
                      await deleteGame(existing.id);
                    } catch (e) {
                      setSubmitError(saveErrorText(e, t));
                      return;
                    }
                    navigation.goBack();
                  })();
                }
              }}
            >
              {t('common.delete')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </ScrollView>
  );
}

function previewText(
  t: (k: string, p?: Record<string, unknown>) => string,
  score: { rePerPlayer: number; contraPerPlayer: number },
  isSolo: boolean,
): string {
  const value = Math.abs(score.contraPerPlayer);
  const solistValue = Math.abs(score.rePerPlayer);
  return isSolo
    ? t('addGame.previewSoloValue', { value, solist: solistValue })
    : t('addGame.previewValue', { value });
}

interface StackingCounterChipProps {
  label: string;
  count: number;
  sign: 1 | -1;
  onTap: () => void;
}

function StackingCounterChip({ label, count, sign, onTap }: StackingCounterChipProps) {
  const value = count * sign;
  const formatted = value > 0 ? `+${value}` : String(value);
  const text = count === 0 ? label : `${label}  ${formatted}`;
  return (
    <Chip selected={count > 0} showSelectedCheck={false} onPress={onTap}>
      {text}
    </Chip>
  );
}
