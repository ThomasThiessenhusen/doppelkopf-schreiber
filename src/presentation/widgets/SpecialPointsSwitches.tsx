import { View } from 'react-native';
import { Switch, Text } from 'react-native-paper';

import { SPECIAL_POINT_KINDS, type SpecialPointKind } from '@/domain/scoring/specialPoints';
import { useTranslation } from '@/presentation/i18n/useTranslation';

export interface SpecialPointsSwitchesProps {
  /** Deaktivierte Sorten. */
  disabled: readonly SpecialPointKind[];
  /** Im Bogen verwendete Sorten: an und nicht bedienbar. */
  locked?: ReadonlySet<SpecialPointKind>;
  onChange: (disabled: readonly SpecialPointKind[]) => void;
}

/** Ein Schalter je Sonderpunkt-Sorte (gilt fuer Re und Kontra), in verbindlicher Reihenfolge. */
export function SpecialPointsSwitches({ disabled, locked, onChange }: SpecialPointsSwitchesProps) {
  const { t } = useTranslation();

  function toggle(kind: SpecialPointKind, on: boolean) {
    const without = disabled.filter((k) => k !== kind);
    const next = on ? without : [...without, kind];
    onChange(SPECIAL_POINT_KINDS.filter((k) => next.includes(k)));
  }

  return (
    <View style={{ gap: 4 }}>
      {SPECIAL_POINT_KINDS.map((kind) => {
        const isLocked = locked?.has(kind) === true;
        const on = isLocked || !disabled.includes(kind);
        return (
          <View key={kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <Text variant="bodyMedium">{t(`specialPoints.${kind}`)}</Text>
              {isLocked && <Text variant="bodySmall">{t('specialPoints.lockedHint')}</Text>}
            </View>
            <Switch value={on} disabled={isLocked} onValueChange={(v) => toggle(kind, v)} />
          </View>
        );
      })}
    </View>
  );
}
