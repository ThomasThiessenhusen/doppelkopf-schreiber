import { useEffect, useState } from 'react';
import { Button, Dialog, Portal, Text, TextInput } from 'react-native-paper';

import { repositories } from '@/application/stores/repositories';
import { useSettingsStore } from '@/application/stores/settingsStore';
import { useTranslation } from '@/presentation/i18n/useTranslation';

interface Props {
  readonly visible: boolean;
  readonly onDismiss: () => void;
  /** Nach dem Speichern (der Name kann auch leer sein = nicht festgelegt). */
  readonly onSaved?: () => void;
}

/** Eingabe von "Dein Name in geteilten Gruppen" (Anzeigename, erscheint als Geraetename). */
export function DisplayNameDialog({ visible, onDismiss, onSaved }: Props) {
  const { t } = useTranslation();
  const loadSettings = useSettingsStore((s) => s.load);
  const setDisplayName = useSettingsStore((s) => s.setDisplayName);
  const [name, setName] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setReady(false);
    void (async () => {
      const current = (await repositories.settings().load()).displayName ?? '';
      if (cancelled) return;
      setName(current);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [visible]);

  async function save() {
    // Der Store darf nur schreiben, wenn er geladen ist (sonst ueberschreibt er mit Standardwerten).
    if (useSettingsStore.getState().state.status !== 'data') await loadSettings();
    await setDisplayName(name);
    onSaved?.();
    onDismiss();
  }

  return (
    <Portal>
      <Dialog visible={visible} onDismiss={onDismiss}>
        <Dialog.Title>{t('sync.displayNameTitle')}</Dialog.Title>
        <Dialog.Content style={{ gap: 12 }}>
          <Text variant="bodyMedium">{t('sync.displayNameHint')}</Text>
          <TextInput
            label={t('sync.displayNameLabel')}
            mode="outlined"
            value={name}
            maxLength={40}
            autoFocus
            disabled={!ready}
            onChangeText={setName}
          />
        </Dialog.Content>
        <Dialog.Actions>
          <Button onPress={onDismiss}>{t('common.cancel')}</Button>
          <Button mode="contained" disabled={!ready} onPress={() => void save()}>
            {t('common.save')}
          </Button>
        </Dialog.Actions>
      </Dialog>
    </Portal>
  );
}
