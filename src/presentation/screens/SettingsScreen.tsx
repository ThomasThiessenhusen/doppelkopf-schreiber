import { useEffect, useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { ActivityIndicator, Button, Dialog, Portal, Text } from 'react-native-paper';

import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';

import type { RootStackParamList } from '@/navigation/types';
import { pickImportFile } from '@/data/import/pickImportFile';

import { exportBackup } from '@/application/export/exportService';
import type { ExportFile } from '@/application/export/exportTypes';
import { formatAppVersion, getAppVersionInfo } from '@/core/appVersion';
import { saveExportToFile, shareExport } from '@/data/export/fileShare';
import type { LanguagePreference } from '@/domain/models/appSettings';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import { useSettingsStore } from '@/application/stores/settingsStore';
import { applyLanguage } from '@/presentation/i18n';
import { storageModeKey } from '@/presentation/i18n/storageModeKey';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { useStorageMode } from '@/presentation/hooks/useStorageMode';
import { OptionSelect } from '@/presentation/widgets/OptionSelect';
import { DisplayNameDialog } from '@/presentation/screens/sync/DisplayNameDialog';
import { SpecialPointsSwitches } from '@/presentation/widgets/SpecialPointsSwitches';

export function SettingsScreen() {
  const { t } = useTranslation();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const state = useSettingsStore((s) => s.state);
  const load = useSettingsStore((s) => s.load);
  const setDefaultStackingMode = useSettingsStore((s) => s.setDefaultStackingMode);
  const setLanguage = useSettingsStore((s) => s.setLanguage);
  const setDisabledSpecialPoints = useSettingsStore((s) => s.setDisabledSpecialPoints);
  const storageMode = useStorageMode();
  const [nameDialog, setNameDialog] = useState(false);
  /** Backup mit Zugangsschluesseln geteilter Gruppen wartet auf die Bestaetigung des Hinweises. */
  const [pendingBackup, setPendingBackup] = useState<{
    file: ExportFile;
    mode: 'share' | 'save';
  } | null>(null);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === 'loading') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }

  if (state.status === 'error') {
    return (
      <View style={{ flex: 1, padding: 24, justifyContent: 'center' }}>
        <Text variant="bodyMedium">
          {t('common.errorLoading')}: {state.error.message}
        </Text>
      </View>
    );
  }

  async function deliverBackup(file: ExportFile, mode: 'share' | 'save') {
    try {
      if (mode === 'share') await shareExport(file);
      else await saveExportToFile(file);
    } catch (e) {
      console.error(t('exportImport.exportFailed'), e);
    }
  }

  /** Ruling 27: enthaelt das Backup Zugangsschluessel geteilter Gruppen, erst warnen. */
  async function startBackup(mode: 'share' | 'save') {
    try {
      const file = await exportBackup();
      if ((file.envelope.payload.syncGroups?.length ?? 0) > 0) setPendingBackup({ file, mode });
      else await deliverBackup(file, mode);
    } catch (e) {
      console.error(t('exportImport.exportFailed'), e);
    }
  }

  async function onLanguageChange(next: LanguagePreference) {
    await setLanguage(next);
    await applyLanguage(next);
  }

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 24 }}>
      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('settings.stackingTitle')}</Text>
        <Text variant="bodySmall">{t('settings.stackingHint')}</Text>
        <OptionSelect<BockStackingMode>
          value={state.value.defaultStackingMode}
          onChange={(v) => {
            void setDefaultStackingMode(v);
          }}
          options={[
            { value: BockStackingMode.sequential, label: t('settings.stackingSequential') },
            { value: BockStackingMode.doppelbock, label: t('settings.stackingDoppelbock') },
            { value: BockStackingMode.off, label: t('settings.stackingOff') },
          ]}
        />
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('specialPoints.title')}</Text>
        <Text variant="bodySmall">{t('specialPoints.hint')}</Text>
        <SpecialPointsSwitches
          disabled={state.value.disabledSpecialPoints}
          onChange={(next) => {
            void setDisabledSpecialPoints(next);
          }}
        />
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('sync.displayNameTitle')}</Text>
        <Text variant="bodySmall">{t('sync.displayNameHint')}</Text>
        <Text variant="bodyLarge">{state.value.displayName ?? t('sync.displayNameNotSet')}</Text>
        <Button
          mode="contained-tonal"
          icon="account-edit"
          style={{ alignSelf: 'flex-start' }}
          onPress={() => setNameDialog(true)}
        >
          {t('sync.displayNameChange')}
        </Button>
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('settings.languageTitle')}</Text>
        <OptionSelect<LanguagePreference>
          value={state.value.language}
          onChange={(v) => {
            void onLanguageChange(v);
          }}
          options={[
            { value: 'system', label: t('settings.languageSystem') },
            { value: 'de', label: t('settings.languageDe') },
            { value: 'en', label: t('settings.languageEn') },
          ]}
        />
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('exportImport.exportBackupButton')}</Text>
        <Button
          mode="contained-tonal"
          icon="export"
          onPress={() => {
            void startBackup('share');
          }}
        >
          {Platform.OS === 'android'
            ? t('exportImport.shareBackupButton')
            : t('exportImport.exportBackupButton')}
        </Button>
        {Platform.OS === 'android' && (
          <Button
            mode="contained-tonal"
            icon="content-save"
            onPress={() => {
              void startBackup('save');
            }}
          >
            {t('exportImport.saveBackupButton')}
          </Button>
        )}
        <Button
          mode="contained-tonal"
          icon="import"
          onPress={() => {
            void (async () => {
              const res = await pickImportFile();
              if (res.status === 'cancelled') return;
              navigation.navigate('ImportReview', { fileUri: res.uri });
            })();
          }}
        >
          {t('exportImport.importButton')}
        </Button>
        <Button
          mode="contained-tonal"
          icon="file-document-edit-outline"
          onPress={() => navigation.navigate('PaperSheetStart')}
        >
          {t('nav.paperStart')}
        </Button>
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('storage.title')}</Text>
        <Text variant="bodySmall">
          {storageMode === null ? t('common.loading') : t(storageModeKey(storageMode))}
        </Text>
      </View>

      <View style={{ gap: 12 }}>
        <Text variant="titleMedium">{t('settings.versionTitle')}</Text>
        <Text variant="bodySmall" selectable>
          {formatAppVersion(getAppVersionInfo(), t('settings.buildLabel'))}
        </Text>
      </View>

      <DisplayNameDialog visible={nameDialog} onDismiss={() => setNameDialog(false)} />
      <Portal>
        <Dialog visible={pendingBackup !== null} onDismiss={() => setPendingBackup(null)}>
          <Dialog.Title>{t('exportImport.exportBackupButton')}</Dialog.Title>
          <Dialog.Content>
            <Text variant="bodyMedium">{t('exportImport.backupSyncWarning')}</Text>
          </Dialog.Content>
          <Dialog.Actions>
            <Button onPress={() => setPendingBackup(null)}>{t('common.cancel')}</Button>
            <Button
              mode="contained"
              onPress={() => {
                const pending = pendingBackup;
                setPendingBackup(null);
                if (pending !== null) void deliverBackup(pending.file, pending.mode);
              }}
            >
              {t('exportImport.backupSyncContinue')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </ScrollView>
  );
}
