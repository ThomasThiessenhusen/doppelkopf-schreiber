import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { Button, HelperText, Text, TextInput } from 'react-native-paper';

import { parseInviteKey } from '@/application/sync/joinGroup';
import type { RootStackParamList } from '@/navigation/types';
import { useTranslation } from '@/presentation/i18n/useTranslation';

interface Props {
  readonly initialKey?: string;
}

/** Einstieg zum Beitreten: Link einfuegen oder (nur nativ) QR-Code scannen. */
export function JoinGroupScreen({ initialKey }: Props) {
  const { t } = useTranslation();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [text, setText] = useState(initialKey ?? '');
  const [invalid, setInvalid] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const canScan = Platform.OS !== 'web';
  const scanHandled = useRef(false);

  function go(raw: string) {
    const key = parseInviteKey(raw);
    if (key === null) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setScanning(false);
    navigation.navigate('JoinReview', { key });
  }

  async function startScan() {
    const p = permission?.granted === true ? permission : await requestPermission();
    scanHandled.current = false;
    if (p.granted) setScanning(true);
  }

  const denied = permission !== null && !permission.granted && !permission.canAskAgain;

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
      <Text variant="bodyMedium">{t('sync.joinIntro')}</Text>
      <View>
        <TextInput
          label={t('sync.joinLinkLabel')}
          mode="outlined"
          value={text}
          autoCapitalize="none"
          autoCorrect={false}
          error={invalid}
          onChangeText={(v) => {
            setText(v);
            setInvalid(false);
          }}
        />
        <HelperText type="error" visible={invalid}>
          {t('sync.joinInvalidLink')}
        </HelperText>
      </View>
      <Button mode="contained" disabled={text.trim() === ''} onPress={() => go(text)}>
        {t('sync.joinNext')}
      </Button>

      {canScan && !scanning && (
        <Button mode="outlined" icon="qrcode-scan" onPress={() => void startScan()}>
          {t('sync.joinScan')}
        </Button>
      )}
      {canScan && denied && <Text variant="bodySmall">{t('sync.joinCameraDenied')}</Text>}
      {canScan && scanning && (
        <View style={{ gap: 8 }}>
          <Text variant="bodySmall">{t('sync.joinScanHint')}</Text>
          <CameraView
            style={{ height: 320, borderRadius: 12, overflow: 'hidden' }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={({ data }) => {
              // Nur gueltige Einladungen beenden das Scannen; sonst weiter suchen.
              if (scanHandled.current || parseInviteKey(data) === null) return;
              scanHandled.current = true;
              go(data);
            }}
          />
          <Button onPress={() => setScanning(false)}>{t('sync.joinScanCancel')}</Button>
        </View>
      )}
    </ScrollView>
  );
}
