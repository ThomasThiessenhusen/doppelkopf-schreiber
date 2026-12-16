import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

import type { RootStackParamList } from '@/navigation/types';
import { readTextFile } from '@/data/local/readTextFile';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  Card,
  Dialog,
  Divider,
  HelperText,
  List,
  Menu,
  Portal,
  Text,
} from 'react-native-paper';

import {
  applyImportPlan,
  countSyncOutboxDiscarded,
  type ImportResult,
} from '@/application/import/importApply';
import {
  buildImportPlan,
  type GroupAction,
  type ImportPlan,
  type LocalState,
  type PlayerAction,
  type PlayerDecision,
  type SettingsAction,
  type SheetAction,
} from '@/application/import/importDiff';
import {
  parseExportFile,
  ParseError,
  type ParsedExportFile,
} from '@/application/import/importParser';
import { repositories } from '@/application/stores/repositories';
import type { Player } from '@/domain/models/player';
import type { SheetGroup } from '@/domain/models/sheetGroup';
import { useTranslation } from '@/presentation/i18n/useTranslation';

interface PreparedState {
  parsed: ParsedExportFile;
  initialPlan: ImportPlan;
  local: LocalState;
}

export interface ImportReviewScreenProps {
  fileUri: string;
}

type TFunc = (k: string, p?: Record<string, unknown>) => string;

export function ImportReviewScreen({ fileUri }: ImportReviewScreenProps) {
  const { t } = useTranslation();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [prepared, setPrepared] = useState<PreparedState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [playerActions, setPlayerActions] = useState<Record<string, PlayerAction>>({});
  const [sheetActions, setSheetActions] = useState<Record<string, SheetAction>>({});
  const [groupActions, setGroupActions] = useState<Record<string, GroupAction>>({});
  const [settingsAction, setSettingsAction] = useState<SettingsAction | null>(null);
  const [applying, setApplying] = useState(false);
  /** Warnung vor dem Import: ungesendete Aenderungen geteilter Gruppen gehen verloren. */
  const [outboxWarning, setOutboxWarning] = useState<{ plan: ImportPlan; count: number } | null>(
    null,
  );
  /** Hinweis nach dem Import: uebersprungene Boegen/Verbindungen geteilter Gruppen. */
  const [importNotice, setImportNotice] = useState<ImportResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        let text: string;
        try {
          text = await readTextFile(fileUri);
        } finally {
          // Im Web ist fileUri eine `blob:`-URL von pickImportFile.web.ts; sie
          // muss freigegeben werden, sonst haelt das Dokument die Datei fuer
          // immer im Speicher. Erst NACH dem Read revoken, sonst bricht der
          // Read ab. Native URIs (file:// / content://) bleiben unberuehrt.
          if (fileUri.startsWith('blob:')) {
            URL.revokeObjectURL(fileUri);
          }
        }
        const parsed = parseExportFile(text);
        const local: LocalState = {
          players: await repositories.player().loadAll(),
          groups: await repositories.sheetGroup().loadAll(),
          sheets: await repositories.gameSheet().loadAll(),
          settings: await repositories.settings().load(),
        };
        const initialPlan = buildImportPlan(parsed, local);
        if (cancelled) return;
        setPrepared({ parsed, initialPlan, local });
        setPlayerActions(
          Object.fromEntries(initialPlan.players.map((d) => [d.imported.id, d.suggested])),
        );
        setSheetActions(
          Object.fromEntries(initialPlan.sheets.map((d) => [d.imported.id, d.suggested])),
        );
        setGroupActions(
          Object.fromEntries(initialPlan.groups.map((d) => [d.imported.id, d.suggested])),
        );
        setSettingsAction(initialPlan.settings?.suggested ?? null);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof ParseError ? e.message : `${e}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileUri]);

  const recomputedPlan = useMemo<ImportPlan | null>(() => {
    if (prepared === null) return null;
    const re = buildImportPlan(prepared.parsed, prepared.local, {
      playerOverrides: playerActions,
    });
    return {
      ...prepared.initialPlan,
      sheets: prepared.initialPlan.sheets.map((d) => {
        const r = re.sheets.find((s) => s.imported.id === d.imported.id);
        return {
          ...d,
          suggested: r?.suggested ?? d.suggested,
          possibleDuplicateOf: r?.possibleDuplicateOf ?? d.possibleDuplicateOf,
        };
      }),
    };
  }, [prepared, playerActions]);

  if (error !== null) {
    return (
      <View style={{ flex: 1, padding: 24, justifyContent: 'center' }}>
        <Text variant="titleMedium">{t('exportImport.importFailed')}</Text>
        <HelperText type="error" visible>
          {error}
        </HelperText>
        <Button mode="contained-tonal" onPress={() => navigation.goBack()}>
          {t('exportImport.cancelButton')}
        </Button>
      </View>
    );
  }

  if (prepared === null || recomputedPlan === null) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }

  async function onApply(outboxConfirmed = false, confirmedPlan?: ImportPlan) {
    if (prepared === null) return;
    setApplying(true);
    const plan: ImportPlan = confirmedPlan ?? {
      players: prepared.initialPlan.players.map((d) => ({
        ...d,
        suggested: playerActions[d.imported.id] ?? d.suggested,
      })),
      groups: prepared.initialPlan.groups.map((d) => ({
        ...d,
        suggested: groupActions[d.imported.id] ?? d.suggested,
      })),
      sheets: (recomputedPlan?.sheets ?? prepared.initialPlan.sheets).map((d) => ({
        ...d,
        suggested: sheetActions[d.imported.id] ?? d.suggested,
      })),
      settings:
        prepared.initialPlan.settings === null
          ? null
          : { suggested: settingsAction ?? prepared.initialPlan.settings.suggested },
    };
    try {
      const syncGroups = prepared.parsed.envelope.payload.syncGroups;
      if (!outboxConfirmed && syncGroups !== undefined && syncGroups.length > 0) {
        const count = await countSyncOutboxDiscarded(syncGroups, plan);
        if (count > 0) {
          setOutboxWarning({ plan, count });
          return;
        }
      }
      await runImport(plan);
    } catch (e) {
      setError(`${e}`);
    } finally {
      setApplying(false);
    }
  }

  async function runImport(plan: ImportPlan) {
    if (prepared === null) return;
    const result = await applyImportPlan(plan, {
      settings: prepared.parsed.envelope.payload.settings ?? undefined,
      syncGroups: prepared.parsed.envelope.payload.syncGroups,
    });
    if (result.sharedSheetsSkipped > 0 || result.syncGroupsSkipped > 0) {
      setImportNotice(result);
    } else {
      navigation.reset({ index: 0, routes: [{ name: 'Home' }] });
    }
  }

  const visiblePlayers = recomputedPlan.players.filter(
    (d) => d.suggested.kind !== 'useLocal',
  );
  const visibleGroups = recomputedPlan.groups.filter(
    (d) => d.suggested.kind !== 'useLocal',
  );
  const visibleSheets = recomputedPlan.sheets.filter(
    (d) => d.suggested.kind !== 'useLocal',
  );

  return (
    <ScrollView contentContainerStyle={{ padding: 12, gap: 16, paddingBottom: 80 }}>
      {visiblePlayers.length > 0 && (
        <Card>
          <Card.Title title={t('exportImport.sectionPlayers')} />
          <Card.Content>
            {visiblePlayers.map((d, i) => (
              <View key={d.imported.id}>
                {i > 0 && <Divider />}
                <PlayerRow
                  decision={d}
                  action={playerActions[d.imported.id] ?? d.suggested}
                  localPool={prepared.local.players}
                  onChange={(a) =>
                    setPlayerActions((prev) => ({ ...prev, [d.imported.id]: a }))
                  }
                />
              </View>
            ))}
          </Card.Content>
        </Card>
      )}

      {visibleGroups.length > 0 && (
        <Card>
          <Card.Title title={t('exportImport.sectionGroups')} />
          <Card.Content>
            {visibleGroups.map((d, i) => (
              <View key={d.imported.id}>
                {i > 0 && <Divider />}
                <SheetOrGroupRow
                  title={d.imported.name}
                  subtitle={null}
                  action={groupActions[d.imported.id] ?? d.suggested}
                  isExisting={d.localExisting !== null}
                  mergeTarget={d.localMatchByName}
                  warning={
                    d.localMatchByName !== null
                      ? t('exportImport.groupSameNameHint', { name: d.localMatchByName.name })
                      : null
                  }
                  onChange={(a) =>
                    setGroupActions((prev) => ({ ...prev, [d.imported.id]: a }))
                  }
                />
              </View>
            ))}
          </Card.Content>
        </Card>
      )}

      {visibleSheets.length > 0 && (
        <Card>
          <Card.Title title={t('exportImport.sectionSheets')} />
          <Card.Content>
            {visibleSheets.map((d, i) => (
              <View key={d.imported.id}>
                {i > 0 && <Divider />}
                <SheetOrGroupRow
                  title={d.imported.title ?? d.imported.id}
                  subtitle={d.imported.updatedAt.toLocaleString()}
                  action={sheetActions[d.imported.id] ?? d.suggested}
                  isExisting={d.localExisting !== null}
                  isBlocked={d.suggested.kind === 'skip' && d.localExisting === null}
                  warning={
                    d.possibleDuplicateOf !== null
                      ? t('exportImport.sheetDuplicateWarning', {
                          title: d.possibleDuplicateOf.title ?? d.possibleDuplicateOf.id,
                          date: d.possibleDuplicateOf.playedAt.toLocaleDateString(),
                        })
                      : null
                  }
                  onChange={(a) => {
                    if (a.kind === 'mergeInto') return;
                    setSheetActions((prev) => ({ ...prev, [d.imported.id]: a }));
                  }}
                />
              </View>
            ))}
          </Card.Content>
        </Card>
      )}

      {prepared.initialPlan.settings !== null && (
        <Card>
          <Card.Title title={t('exportImport.sectionSettings')} />
          <Card.Content>
            <Button
              mode={settingsAction === 'replace' ? 'contained' : 'outlined'}
              onPress={() => setSettingsAction('replace')}
              style={{ marginBottom: 8 }}
            >
              {t('exportImport.actionReplaceSettings')}
            </Button>
            <Button
              mode={settingsAction === 'keep' ? 'contained' : 'outlined'}
              onPress={() => setSettingsAction('keep')}
            >
              {t('exportImport.actionKeepSettings')}
            </Button>
          </Card.Content>
        </Card>
      )}

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button mode="outlined" style={{ flex: 1 }} onPress={() => navigation.goBack()}>
          {t('exportImport.cancelButton')}
        </Button>
        <Button
          mode="contained"
          style={{ flex: 1 }}
          loading={applying}
          onPress={() => void onApply()}
        >
          {t('exportImport.applyButton')}
        </Button>
      </View>

      <Portal>
        <Dialog visible={outboxWarning !== null} onDismiss={() => setOutboxWarning(null)}>
          <Dialog.Title>{t('exportImport.reviewTitle')}</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium">
              {t('exportImport.importOutboxWarning', { count: outboxWarning?.count ?? 0 })}
            </Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setOutboxWarning(null)}>{t('common.cancel')}</Button>
            <Button
              mode="contained"
              onPress={() => {
                const pending = outboxWarning;
                setOutboxWarning(null);
                if (pending !== null) void onApply(true, pending.plan);
              }}
            >
              {t('exportImport.importOutboxConfirm')}
            </Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={importNotice !== null} dismissable={false}>
          <Dialog.Title>{t('exportImport.importDoneTitle')}</Dialog.Title>
          <Dialog.Content style={{ gap: 8 }}>
            {(importNotice?.sharedSheetsSkipped ?? 0) > 0 && (
              <Text variant="bodyMedium">
                {t('exportImport.importSharedSkipped', {
                  count: importNotice?.sharedSheetsSkipped ?? 0,
                })}
              </Text>
            )}
            {(importNotice?.syncGroupsSkipped ?? 0) > 0 && (
              <Text variant="bodyMedium">
                {t('exportImport.importSyncGroupsSkipped', {
                  count: importNotice?.syncGroupsSkipped ?? 0,
                })}
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button
              mode="contained"
              onPress={() => navigation.reset({ index: 0, routes: [{ name: 'Home' }] })}
            >
              {t('common.close')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </ScrollView>
  );
}

function PlayerRow({
  decision,
  action,
  localPool,
  onChange,
}: {
  decision: PlayerDecision;
  action: PlayerAction;
  localPool: readonly Player[];
  onChange: (a: PlayerAction) => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  const label = describePlayerAction(action, localPool, t);
  return (
    <List.Item
      title={decision.imported.playerName}
      description={label}
      right={() => (
        <Menu
          visible={menuOpen}
          onDismiss={() => setMenuOpen(false)}
          anchor={
            <Button onPress={() => setMenuOpen(true)} mode="text">
              {label}
            </Button>
          }
        >
          <Menu.Item
            title={t('exportImport.actionAddAsNew')}
            onPress={() => {
              onChange({ kind: 'addAsNew' });
              setMenuOpen(false);
            }}
          />
          {localPool.length > 0 && <Divider />}
          {localPool.map((p) => (
            <Menu.Item
              key={p.id}
              title={t('exportImport.actionMergeInto', { name: p.playerName })}
              onPress={() => {
                onChange({ kind: 'mergeInto', localId: p.id });
                setMenuOpen(false);
              }}
            />
          ))}
          <Divider />
          <Menu.Item
            title={t('exportImport.actionSkip')}
            onPress={() => {
              onChange({ kind: 'skip' });
              setMenuOpen(false);
            }}
          />
        </Menu>
      )}
    />
  );
}

function describePlayerAction(
  action: PlayerAction,
  localPool: readonly Player[],
  t: TFunc,
): string {
  switch (action.kind) {
    case 'addAsNew':
      return t('exportImport.actionAddAsNew');
    case 'mergeInto': {
      const target = localPool.find((p) => p.id === action.localId);
      return t('exportImport.actionMergeInto', {
        name: target?.playerName ?? action.localId,
      });
    }
    case 'useLocal':
      return t('exportImport.actionUseLocal');
    case 'skip':
      return t('exportImport.actionSkip');
  }
}

function SheetOrGroupRow({
  title,
  subtitle,
  action,
  isExisting,
  isBlocked,
  mergeTarget,
  warning,
  onChange,
}: {
  title: string;
  subtitle: string | null;
  action: GroupAction;
  isExisting: boolean;
  isBlocked?: boolean;
  /** Nur Gruppen: gleichnamige lokale Gruppe, in die zusammengefuehrt werden kann. */
  mergeTarget?: SheetGroup | null;
  warning?: string | null;
  onChange: (a: GroupAction) => void;
}) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  if (isBlocked === true) {
    return <List.Item title={title} description={t('exportImport.skipDependentSheet')} />;
  }
  const description = [subtitle, warning]
    .filter((x): x is string => x !== null && x !== undefined)
    .join('\n');
  return (
    <List.Item
      title={title}
      description={description === '' ? undefined : description}
      descriptionNumberOfLines={4}
      right={() => (
        <Menu
          visible={menuOpen}
          onDismiss={() => setMenuOpen(false)}
          anchor={
            <Button onPress={() => setMenuOpen(true)} mode="text">
              {describeSheetAction(action, t)}
            </Button>
          }
        >
          {isExisting ? (
            <>
              <Menu.Item
                title={t('exportImport.actionReplaceLocal')}
                onPress={() => {
                  onChange({ kind: 'replaceLocal' });
                  setMenuOpen(false);
                }}
              />
              <Menu.Item
                title={t('exportImport.actionKeepLocal')}
                onPress={() => {
                  onChange({ kind: 'keepLocal' });
                  setMenuOpen(false);
                }}
              />
              <Menu.Item
                title={t('exportImport.actionAddCopy')}
                onPress={() => {
                  onChange({ kind: 'addCopy' });
                  setMenuOpen(false);
                }}
              />
            </>
          ) : (
            <>
              {mergeTarget != null && (
                <Menu.Item
                  title={t('exportImport.actionMergeInto', { name: mergeTarget.name })}
                  onPress={() => {
                    onChange({ kind: 'mergeInto', localId: mergeTarget.id });
                    setMenuOpen(false);
                  }}
                />
              )}
              <Menu.Item
                title={t('exportImport.actionAddAsNew')}
                onPress={() => {
                  onChange({ kind: 'addAsNew' });
                  setMenuOpen(false);
                }}
              />
              <Menu.Item
                title={t('exportImport.actionAddCopy')}
                onPress={() => {
                  onChange({ kind: 'addCopy' });
                  setMenuOpen(false);
                }}
              />
            </>
          )}
          <Divider />
          <Menu.Item
            title={t('exportImport.actionSkip')}
            onPress={() => {
              onChange({ kind: 'skip' });
              setMenuOpen(false);
            }}
          />
        </Menu>
      )}
    />
  );
}

function describeSheetAction(action: GroupAction, t: TFunc): string {
  switch (action.kind) {
    case 'mergeInto':
      return t('exportImport.actionMergeGroup');
    case 'useLocal':
      return t('exportImport.actionUseLocal');
    case 'addAsNew':
      return t('exportImport.actionAddAsNew');
    case 'replaceLocal':
      return t('exportImport.actionReplaceLocal');
    case 'keepLocal':
      return t('exportImport.actionKeepLocal');
    case 'addCopy':
      return t('exportImport.actionAddCopy');
    case 'skip':
      return t('exportImport.actionSkip');
  }
}
