import { useState } from 'react';
import { View } from 'react-native';
import { Button, Menu } from 'react-native-paper';

export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
}

interface Props<T extends string> {
  readonly value: T;
  readonly options: readonly SelectOption<T>[];
  readonly onChange: (value: T) => void;
}

/** Auswahlliste (Listbox): zeigt den aktuellen Wert, Tippen oeffnet ein Menue mit allen Optionen. */
export function OptionSelect<T extends string>({ value, options, onChange }: Props<T>) {
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.value === value);

  return (
    <View style={{ alignItems: 'flex-start' }}>
      <Menu
        visible={open}
        onDismiss={() => setOpen(false)}
        anchorPosition="bottom"
        anchor={
          <Button
            mode="outlined"
            icon="menu-down"
            contentStyle={{ flexDirection: 'row-reverse' }}
            onPress={() => setOpen(true)}
          >
            {current?.label ?? ''}
          </Button>
        }
      >
        {options.map((o) => (
          <Menu.Item
            key={o.value}
            title={o.label}
            leadingIcon={o.value === value ? 'check' : undefined}
            onPress={() => {
              setOpen(false);
              if (o.value !== value) onChange(o.value);
            }}
          />
        ))}
      </Menu>
    </View>
  );
}
