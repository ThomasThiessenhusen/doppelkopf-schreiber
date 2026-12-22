import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, Platform, View } from 'react-native';
import {
  ActivityIndicator,
  Button,
  Dialog,
  FAB,
  IconButton,
  List,
  Menu,
  Portal,
  RadioButton,
  SegmentedButtons,
  Text,
  TextInput,
} from 'react-native-paper';

import { newId } from '@/core/id';
import { exportGroup } from '@/application/export/exportService';
import { repositories } from '@/application/stores/repositories';
import { deleteForAll, isAdmin, NotAdminError, rotateKey } from '@/application/sync/groupAdmin';
import { useSyncStore } from '@/application/sync/syncStore';
import { createSyncApi, SyncHttpError, SyncOfflineError } from '@/data/sync/syncApi';
import type { SharedGroupState } from '@/data/sync/syncState';
import { saveExportToFile, shareExport } from '@/data/export/fileShare';
import { GroupType, groupTypeLabelKey } from '@/domain/models/groupType';
import { seriesOverview, seriesRef, type SeriesInfo } from '@/domain/models/series';
import type { SeriesRef, SheetGroup } from '@/domain/models/sheetGroup';
import type { RootStackParamList } from '@/navigation/types';
import { useSheetGroupListStore } from '@/application/stores/sheetGroupListStore';
import { useSheetListStore } from '@/application/stores/sheetListStore';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { MAX_TEXT_LENGTH } from '@/presentation/inputLimits';
import { InviteDialog, ShareGroupDialog } from '@/presentation/screens/sync/ShareGroupDialog';
import { SyncStatusBadge } from '@/presentation/widgets/SyncStatusBadge';

interface EditorState {
  open: boolean;
  /** `null` = Neuanlage. */
  editing: SheetGroup | null;
  name: string;
  type: GroupType;
  /** Bei Rename: Typ nicht aenderbar; nur durch „Typ aendern" im Popup-Menu. */
  typeLocked: boolean;
  /** Nur bei Neuanlage: Serie der neuen Gruppe (`null` = keine). */
  seriesId: string | null;
}

/** Zeile der Liste: Ueberschrift einer Serie (`null` = „Ohne Serie") oder eine Gruppe. */
type ListItem =
  | { readonly kind: 'header'; readonly series: SeriesInfo | null }
  | { readonly kind: 'group'; readonly group: SheetGroup };

/** Wert der Auswahl „Neue Serie" im Zuordnen-Dialog. */
const NEW_SERIES = '__new__';

type ConfirmKind = 'rotate' | 'deleteAll' | 'unshare';

interface SyncInfo {
  readonly state: SharedGroupState;
  readonly admin: boolean;
}

const editorClosed: EditorState = {
  open: false,
  editing: null,
  name: '',
  type: GroupType.season,
  typeLocked: false,
  seriesId: null,
};

export function GroupManagementScreen() {
  const { t } = useTranslation();
  const loading = useSheetGroupListStore((s) => s.loading);
  const groups = useSheetGroupListStore((s) => s.groups);
  const refresh = useSheetGroupListStore((s) => s.refresh);
  const createGroup = useSheetGroupListStore((s) => s.create);
  const renameGroup = useSheetGroupListStore((s) => s.rename);
  const setType = useSheetGroupListStore((s) => s.setType);
  const deleteWithSheetsDecoupled = useSheetGroupListStore(
    (s) => s.deleteWithSheetsDecoupled,
  );
  const deleteWithSheetsCascaded = useSheetGroupListStore(
    (s) => s.deleteWithSheetsCascaded,
  );
  const setSeries = useSheetGroupListStore((s) => s.setSeries);
  const renameSeries = useSheetGroupListStore((s) => s.renameSeries);
  const dissolveSeries = useSheetGroupListStore((s) => s.dissolveSeries);
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const allSeries = useMemo(() => seriesOverview(groups), [groups]);
  const items = useMemo<ListItem[]>(() => {
    if (allSeries.length === 0) return groups.map((group) => ({ kind: 'group', group }));
    const out: ListItem[] = [];
    for (const series of allSeries) {
      out.push({ kind: 'header', series });
      for (const group of groups) {
        if (group.series?.id === series.id) out.push({ kind: 'group', group });
      }
    }
    const loose = groups.filter((g) => g.series === undefined);
    if (loose.length > 0) {
      out.push({ kind: 'header', series: null });
      for (const group of loose) out.push({ kind: 'group', group });
    }
    return out;
  }, [allSeries, groups]);

  const sheets = useSheetListStore((s) => s.sheets);
  const refreshSheets = useSheetListStore((s) => s.refresh);

  useEffect(() => {
    void refresh();
    void refreshSheets();
  }, [refresh, refreshSheets]);

  const [editor, setEditor] = useState<EditorState>(editorClosed);
  const [menuForId, setMenuForId] = useState<string | null>(null);
  const [typeDialog, setTypeDialog] = useState<SheetGroup | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SheetGroup | null>(null);

  // Serien
  const [seriesMenuForId, setSeriesMenuForId] = useState<string | null>(null);
  const [assignTarget, setAssignTarget] = useState<SheetGroup | null>(null);
  const [assignChoice, setAssignChoice] = useState<string>(NEW_SERIES);
  const [newSeriesName, setNewSeriesName] = useState('');
  const [seriesRenameTarget, setSeriesRenameTarget] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [dissolveTarget, setDissolveTarget] = useState<SeriesInfo | null>(null);

  // Teilen und Verwaltung geteilter Gruppen
  const syncView = useSyncStore((s) => s.byGroup);
  const [syncInfo, setSyncInfo] = useState<Record<string, SyncInfo>>({});
  const [shareTarget, setShareTarget] = useState<SheetGroup | null>(null);
  const [inviteTarget, setInviteTarget] = useState<SheetGroup | null>(null);
  const [confirm, setConfirm] = useState<{ kind: ConfirmKind; group: SheetGroup } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const reloadSync = useCallback(async () => {
    const states = await repositories.syncState().loadAllGroups();
    const entries = await Promise.all(
      states.map(async (state) => [state.groupId, { state, admin: await isAdmin(state.groupId) }] as const),
    );
    setSyncInfo(Object.fromEntries(entries));
  }, []);

  // Neu laden, wenn der Abgleich seinen Status aendert (z. B. Gruppe nicht mehr geteilt).
  useEffect(() => {
    void reloadSync();
  }, [reloadSync, syncView]);

  async function runConfirm() {
    if (confirm === null) return;
    const { kind, group } = confirm;
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      if (kind === 'rotate') {
        await rotateKey(group.id, createSyncApi());
        setInviteTarget(group);
      } else if (kind === 'deleteAll') {
        await deleteForAll(group.id, createSyncApi());
      } else {
        // Ruling 32 (6): State bleibt als 'unshared' (Wiederbeitritt per Ruling 24 moeglich).
        await useSyncStore.getState().unshareLocal(group.id);
      }
      setConfirm(null);
      await reloadSync();
    } catch (e) {
      // Ruling 31 (h): Gruppe auf dem Server schon weg -> lokal abkoppeln anbieten.
      if (kind === 'deleteAll' && e instanceof SyncHttpError && (e.status === 404 || e.status === 410)) {
        setConfirm({ kind: 'unshare', group });
        setConfirmError(t('sync.deleteAllGone'));
        return;
      }
      if (e instanceof SyncOfflineError) setConfirmError(t('sync.shareOffline'));
      else if (e instanceof NotAdminError) setConfirmError(t('sync.actionFailed', { error: e.message }));
      else setConfirmError(t('sync.actionFailed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setConfirmBusy(false);
    }
  }

  function openNew() {
    setEditor({
      open: true,
      editing: null,
      name: '',
      type: GroupType.season,
      typeLocked: false,
      seriesId: newestSeriesId(groups),
    });
  }

  function openAssign(g: SheetGroup) {
    const firstOther = allSeries.find((s) => s.id !== g.series?.id);
    setAssignChoice(firstOther?.id ?? NEW_SERIES);
    setNewSeriesName('');
    setAssignTarget(g);
  }

  async function submitAssign() {
    if (assignTarget === null) return;
    let target: SeriesRef | null = null;
    if (assignChoice === NEW_SERIES) {
      const name = newSeriesName.trim();
      if (name !== '') target = { id: newId(), name };
    } else {
      const info = allSeries.find((s) => s.id === assignChoice);
      if (info !== undefined) target = seriesRef(info);
    }
    if (target !== null) await setSeries(assignTarget.id, target);
    setAssignTarget(null);
  }

  async function submitSeriesRename() {
    if (seriesRenameTarget === null) return;
    const name = seriesRenameTarget.name.trim();
    const current = allSeries.find((s) => s.id === seriesRenameTarget.id);
    if (name !== '' && current !== undefined && name !== current.name) {
      await renameSeries(seriesRenameTarget.id, name);
    }
    setSeriesRenameTarget(null);
  }

  function openRename(g: SheetGroup) {
    setEditor({
      open: true,
      editing: g,
      name: g.name,
      type: g.type,
      typeLocked: true,
      seriesId: null,
    });
  }

  async function submitEditor() {
    const name = editor.name.trim();
    if (name === '') {
      setEditor({ ...editor, open: false });
      return;
    }
    if (editor.editing === null) {
      const info = allSeries.find((s) => s.id === editor.seriesId);
      await createGroup({
        name,
        type: editor.type,
        ...(info === undefined ? {} : { series: seriesRef(info) }),
      });
    } else if (name !== editor.editing.name) {
      await renameGroup(editor.editing.id, name);
    }
    setEditor(editorClosed);
  }

  async function submitTypeChange(newType: GroupType) {
    if (typeDialog === null) return;
    if (newType !== typeDialog.type) {
      await setType(typeDialog.id, newType);
    }
    setTypeDialog(null);
  }

  const deleteSheetCount = (g: SheetGroup) =>
    sheets.filter((s) => s.groupId === g.id).length;

  return (
    <View style={{ flex: 1 }}>
      {loading && groups.length === 0 ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator />
        </View>
      ) : groups.length === 0 ? (
        <EmptyView />
      ) : (
        <FlatList
          contentContainerStyle={{ paddingTop: 8, paddingBottom: 96 }}
          data={items}
          keyExtractor={(item) =>
            item.kind === 'group' ? item.group.id : `header:${item.series?.id ?? ''}`
          }
          ItemSeparatorComponent={() => (
            <View style={{ height: 1, backgroundColor: 'rgba(0,0,0,0.08)' }} />
          )}
          renderItem={({ item }) => {
            if (item.kind === 'header') {
              const series = item.series;
              if (series === null) {
                return (
                  <List.Subheader style={{ marginTop: 8 }}>{t('groups.series.ungrouped')}</List.Subheader>
                );
              }
              return (
                <List.Item
                  style={{ marginTop: 8 }}
                  title={series.name}
                  titleStyle={{ fontWeight: 'bold' }}
                  description={t('groups.series.headerCount', { count: series.groups.length })}
                  left={(props) => <List.Icon {...props} icon="folder-multiple" />}
                  onPress={() => navigation.navigate('SeriesStats', { seriesId: series.id })}
                  right={() => (
                    <Menu
                      visible={seriesMenuForId === series.id}
                      onDismiss={() => setSeriesMenuForId(null)}
                      anchor={
                        <IconButton
                          icon="dots-vertical"
                          onPress={() => setSeriesMenuForId(series.id)}
                        />
                      }
                    >
                      <Menu.Item
                        title={t('groups.series.menuStats')}
                        onPress={() => {
                          setSeriesMenuForId(null);
                          navigation.navigate('SeriesStats', { seriesId: series.id });
                        }}
                      />
                      <Menu.Item
                        title={t('groups.series.menuRename')}
                        onPress={() => {
                          setSeriesMenuForId(null);
                          setSeriesRenameTarget({ id: series.id, name: series.name });
                        }}
                      />
                      <Menu.Item
                        title={t('groups.series.menuDissolve')}
                        onPress={() => {
                          setSeriesMenuForId(null);
                          setDissolveTarget(series);
                        }}
                      />
                    </Menu>
                  )}
                />
              );
            }
            const g = item.group;
            const count = deleteSheetCount(g);
            const info = syncInfo[g.id];
            const isShared = info !== undefined && info.state.status === 'shared';
            return (
              <List.Item
                title={g.name}
                description={() => (
                  <View style={{ gap: 4 }}>
                    <Text variant="bodyMedium">
                      {t('groups.descriptionLine', { type: t(groupTypeLabelKey(g.type)), count })}
                    </Text>
                    <SyncStatusBadge
                      state={info?.state ?? null}
                      view={syncView[g.id]}
                      admin={info?.admin ?? false}
                    />
                    {isShared ? (
                      <Button
                        compact
                        mode="text"
                        icon="account-plus"
                        style={{ alignSelf: 'flex-start' }}
                        onPress={() => setInviteTarget(g)}
                      >
                        {t('sync.inviteMenu')}
                      </Button>
                    ) : (
                      <Button
                        compact
                        mode="text"
                        icon="share-variant"
                        style={{ alignSelf: 'flex-start' }}
                        onPress={() => setShareTarget(g)}
                      >
                        {t('sync.shareMenu')}
                      </Button>
                    )}
                  </View>
                )}
                right={() => (
                  <Menu
                    visible={menuForId === g.id}
                    onDismiss={() => setMenuForId(null)}
                    anchor={
                      <IconButton icon="dots-vertical" onPress={() => setMenuForId(g.id)} />
                    }
                  >
                    <Menu.Item
                      title={t('groups.menuRename')}
                      onPress={() => {
                        setMenuForId(null);
                        openRename(g);
                      }}
                    />
                    <Menu.Item
                      title={t('groups.menuChangeType')}
                      onPress={() => {
                        setMenuForId(null);
                        setTypeDialog(g);
                      }}
                    />
                    {(g.series === undefined || allSeries.length > 1) && (
                      <Menu.Item
                        title={
                          g.series === undefined
                            ? t('groups.series.menuAssign')
                            : t('groups.series.menuMove')
                        }
                        onPress={() => {
                          setMenuForId(null);
                          openAssign(g);
                        }}
                      />
                    )}
                    {g.series !== undefined && (
                      <Menu.Item
                        title={t('groups.series.menuRemove')}
                        onPress={() => {
                          setMenuForId(null);
                          void setSeries(g.id, null);
                        }}
                      />
                    )}
                    <Menu.Item
                      title={
                        Platform.OS === 'android'
                          ? t('exportImport.shareGroupMenu')
                          : t('exportImport.exportGroupMenu')
                      }
                      onPress={() => {
                        setMenuForId(null);
                        void (async () => {
                          try {
                            const file = await exportGroup(g.id);
                            await shareExport(file);
                          } catch (e) {
                            console.error(t('exportImport.exportFailed'), e);
                          }
                        })();
                      }}
                    />
                    {Platform.OS === 'android' && (
                      <Menu.Item
                        title={t('exportImport.saveGroupMenu')}
                        onPress={() => {
                          setMenuForId(null);
                          void (async () => {
                            try {
                              const file = await exportGroup(g.id);
                              await saveExportToFile(file);
                            } catch (e) {
                              console.error(t('exportImport.exportFailed'), e);
                            }
                          })();
                        }}
                      />
                    )}
                    {info?.admin === true && (
                      <Menu.Item
                        title={t('sync.rotateMenu')}
                        onPress={() => {
                          setMenuForId(null);
                          setConfirmError(null);
                          setConfirm({ kind: 'rotate', group: g });
                        }}
                      />
                    )}
                    {info?.admin === true && (
                      <Menu.Item
                        title={t('sync.deleteAllMenu')}
                        onPress={() => {
                          setMenuForId(null);
                          setConfirmError(null);
                          setConfirm({ kind: 'deleteAll', group: g });
                        }}
                      />
                    )}
                    {info !== undefined && info.state.status !== 'unshared' && (
                      <Menu.Item
                        title={t('sync.unshareMenu')}
                        onPress={() => {
                          setMenuForId(null);
                          setConfirmError(null);
                          setConfirm({ kind: 'unshare', group: g });
                        }}
                      />
                    )}
                    <Menu.Item
                      title={t('groups.menuDelete')}
                      onPress={() => {
                        setMenuForId(null);
                        setDeleteTarget(g);
                      }}
                    />
                  </Menu>
                )}
              />
            );
          }}
        />
      )}

      <FAB
        icon="folder-plus"
        label={t('groups.fabNew')}
        style={{ position: 'absolute', right: 16, bottom: 16 }}
        onPress={openNew}
      />

      <Portal>
        <Dialog visible={editor.open} onDismiss={() => setEditor(editorClosed)}>
          <Dialog.Title>
            {editor.editing === null ? t('groups.editorTitleNew') : t('groups.editorTitleRename')}
          </Dialog.Title>
          <Dialog.Content>
            <TextInput
              label={t('groups.nameLabel')}
              maxLength={MAX_TEXT_LENGTH}
              mode="outlined"
              value={editor.name}
              autoFocus
              onChangeText={(v) => setEditor({ ...editor, name: v })}
            />
            {!editor.typeLocked && (
              <View style={{ marginTop: 12 }}>
                <SegmentedButtons
                  value={editor.type}
                  onValueChange={(v) => setEditor({ ...editor, type: v as GroupType })}
                  buttons={[
                    { value: GroupType.season, label: t('groups.typeSeason') },
                    { value: GroupType.tournament, label: t('groups.typeTournament') },
                  ]}
                />
              </View>
            )}
            {editor.editing === null && allSeries.length > 0 && (
              <View style={{ marginTop: 12 }}>
                <Text variant="labelLarge">{t('groups.series.editorLabel')}</Text>
                <RadioButton.Group
                  value={editor.seriesId ?? ''}
                  onValueChange={(v) => setEditor({ ...editor, seriesId: v === '' ? null : v })}
                >
                  <RadioButton.Item label={t('groups.series.none')} value="" />
                  {allSeries.map((s) => (
                    <RadioButton.Item key={s.id} label={s.name} value={s.id} />
                  ))}
                </RadioButton.Group>
              </View>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setEditor(editorClosed)}>{t('common.cancel')}</Button>
            <Button mode="contained" onPress={() => void submitEditor()}>
              {editor.editing === null ? t('groups.editorCreate') : t('groups.editorSave')}
            </Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={typeDialog !== null} onDismiss={() => setTypeDialog(null)}>
          <Dialog.Title>{t('groups.changeTypeTitle')}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group
              value={typeDialog?.type ?? GroupType.season}
              onValueChange={(v) => void submitTypeChange(v as GroupType)}
            >
              <RadioButton.Item label={t('groups.typeSeason')} value={GroupType.season} />
              <RadioButton.Item label={t('groups.typeTournament')} value={GroupType.tournament} />
            </RadioButton.Group>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setTypeDialog(null)}>{t('common.cancel')}</Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={assignTarget !== null} onDismiss={() => setAssignTarget(null)}>
          <Dialog.Title>{t('groups.series.assignTitle')}</Dialog.Title>
          <Dialog.Content>
            <RadioButton.Group value={assignChoice} onValueChange={setAssignChoice}>
              {allSeries
                .filter((s) => s.id !== assignTarget?.series?.id)
                .map((s) => (
                  <RadioButton.Item key={s.id} label={s.name} value={s.id} />
                ))}
              <RadioButton.Item label={t('groups.series.newSeries')} value={NEW_SERIES} />
            </RadioButton.Group>
            {assignChoice === NEW_SERIES && (
              <TextInput
                label={t('groups.series.nameLabel')}
                mode="outlined"
                value={newSeriesName}
                maxLength={MAX_TEXT_LENGTH}
                autoFocus
                onChangeText={setNewSeriesName}
              />
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setAssignTarget(null)}>{t('common.cancel')}</Button>
            <Button
              mode="contained"
              disabled={assignChoice === NEW_SERIES && newSeriesName.trim() === ''}
              onPress={() => void submitAssign()}
            >
              {t('groups.editorSave')}
            </Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={seriesRenameTarget !== null} onDismiss={() => setSeriesRenameTarget(null)}>
          <Dialog.Title>{t('groups.series.renameTitle')}</Dialog.Title>
          <Dialog.Content>
            <TextInput
              label={t('groups.series.nameLabel')}
              mode="outlined"
              value={seriesRenameTarget?.name ?? ''}
              maxLength={MAX_TEXT_LENGTH}
              autoFocus
              onChangeText={(v) =>
                setSeriesRenameTarget(seriesRenameTarget === null ? null : { ...seriesRenameTarget, name: v })
              }
            />
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setSeriesRenameTarget(null)}>{t('common.cancel')}</Button>
            <Button mode="contained" onPress={() => void submitSeriesRename()}>
              {t('groups.editorSave')}
            </Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={dissolveTarget !== null} onDismiss={() => setDissolveTarget(null)}>
          <Dialog.Title>
            {t('groups.series.dissolveTitle', { name: dissolveTarget?.name ?? '' })}
          </Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium">{t('groups.series.dissolveBody')}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setDissolveTarget(null)}>{t('common.cancel')}</Button>
            <Button
              mode="contained-tonal"
              onPress={() => {
                const target = dissolveTarget;
                setDissolveTarget(null);
                if (target !== null) void dissolveSeries(target.id);
              }}
            >
              {t('groups.series.dissolveConfirm')}
            </Button>
          </Dialog.Actions>
        </Dialog>

        <Dialog visible={deleteTarget !== null} onDismiss={() => setDeleteTarget(null)}>
          <Dialog.Title>
            {t('groups.deleteTitle', { name: deleteTarget?.name ?? '' })}
          </Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium">
              {deleteTarget !== null && deleteSheetCount(deleteTarget) === 0
                ? t('groups.deleteBodyEmpty')
                : t('groups.deleteBodyWithSheets', { count: deleteTarget !== null ? deleteSheetCount(deleteTarget) : 0 })}
            </Text>
            {deleteTarget !== null && syncInfo[deleteTarget.id]?.admin === true && (
              <Text variant="bodyMedium" style={{ marginTop: 12 }}>
                {t('groups.deleteAdminWarning')}
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setDeleteTarget(null)}>{t('common.cancel')}</Button>
            {deleteTarget !== null && deleteSheetCount(deleteTarget) > 0 && (
              <Button
                mode="contained-tonal"
                onPress={async () => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  await deleteWithSheetsDecoupled(target.id);
                }}
              >
                {t('groups.deleteKeepSheets')}
              </Button>
            )}
            <Button
              mode="contained-tonal"
              onPress={async () => {
                const target = deleteTarget;
                if (target === null) return;
                setDeleteTarget(null);
                if (deleteSheetCount(target) > 0) {
                  await deleteWithSheetsCascaded(target.id);
                } else {
                  await deleteWithSheetsDecoupled(target.id);
                }
              }}
            >
              {deleteTarget !== null && deleteSheetCount(deleteTarget) > 0
                ? t('groups.deleteCascade')
                : t('common.delete')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>

      <ShareGroupDialog
        group={shareTarget}
        onDismiss={() => setShareTarget(null)}
        onShared={(g) => {
          setShareTarget(null);
          setInviteTarget(g);
          void reloadSync();
        }}
      />
      <InviteDialog group={inviteTarget} onDismiss={() => setInviteTarget(null)} />

      <Portal>
        <Dialog
          visible={confirm !== null}
          onDismiss={confirmBusy ? undefined : () => setConfirm(null)}
        >
          <Dialog.Title>
            {confirm?.kind === 'rotate'
              ? t('sync.rotateTitle')
              : confirm?.kind === 'deleteAll'
                ? t('sync.deleteAllTitle')
                : t('sync.unshareTitle')}
          </Dialog.Title>
          <Dialog.Content style={{ gap: 12 }}>
            <Text variant="bodyMedium">
              {confirm?.kind === 'rotate'
                ? t('sync.rotateBody')
                : confirm?.kind === 'deleteAll'
                  ? t('sync.deleteAllBody')
                  : t('sync.unshareBody')}
            </Text>
            {confirm?.kind === 'unshare' && syncInfo[confirm.group.id]?.admin === true && (
              <Text variant="bodyMedium">{t('sync.unshareAdminWarning')}</Text>
            )}
            {confirmBusy && <ActivityIndicator />}
            {confirmError !== null && (
              <Text variant="bodyMedium" style={{ color: 'red' }}>
                {confirmError}
              </Text>
            )}
          </Dialog.Content>
          <Dialog.Actions>
            <Button disabled={confirmBusy} onPress={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
            <Button mode="contained" disabled={confirmBusy} onPress={() => void runConfirm()}>
              {confirm?.kind === 'rotate'
                ? t('sync.rotateConfirm')
                : confirm?.kind === 'deleteAll'
                  ? t('sync.deleteAllConfirm')
                  : t('sync.unshareConfirm')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </View>
  );
}

/** Serie der zuletzt angelegten Gruppe (Vorbelegung fuer eine neue Gruppe) oder `null`. */
function newestSeriesId(groups: readonly SheetGroup[]): string | null {
  let newest: SheetGroup | null = null;
  for (const g of groups) {
    if (newest === null || g.createdAt.getTime() > newest.createdAt.getTime()) newest = g;
  }
  return newest?.series?.id ?? null;
}

function EmptyView() {
  const { t } = useTranslation();
  return (
    <View
      style={{ flex: 1, padding: 32, alignItems: 'center', justifyContent: 'center', gap: 16 }}
    >
      <Text variant="headlineSmall">{t('groups.emptyTitle')}</Text>
      <Text variant="bodyMedium" style={{ textAlign: 'center' }}>
        {t('groups.emptyHint')}
      </Text>
    </View>
  );
}
