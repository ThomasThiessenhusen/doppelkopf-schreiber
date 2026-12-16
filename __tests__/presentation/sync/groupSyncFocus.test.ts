import { effectiveFocus } from '@/presentation/hooks/groupSyncFocus';

describe('effectiveFocus', () => {
  test('ohne Anmeldung kein Fokuswunsch', () => {
    expect(effectiveFocus([], 'active')).toBeNull();
  });

  test('Vordergrund fuer alle Gruppen, zuletzt geoeffneter Bogen gewinnt', () => {
    const home = { groupId: null, mode: 'foreground' as const };
    const sheet1 = { groupId: 'g1', mode: 'sheetOpen' as const };
    const sheet2 = { groupId: 'g2', mode: 'sheetOpen' as const };
    expect(effectiveFocus([home], 'active')).toEqual({ groupId: null, mode: 'foreground' });
    expect(effectiveFocus([home, sheet1], 'active')).toEqual({ groupId: 'g1', mode: 'sheetOpen' });
    expect(effectiveFocus([home, sheet1, sheet2], 'inactive')).toEqual({
      groupId: 'g2',
      mode: 'sheetOpen',
    });
  });

  test('Hintergrund stoppt den Takt', () => {
    const sheet1 = { groupId: 'g1', mode: 'sheetOpen' as const };
    expect(effectiveFocus([sheet1], 'background')).toEqual({ groupId: null, mode: 'background' });
  });

  test('offener Bogen ohne geteilte Gruppe zaehlt nur als Vordergrund', () => {
    expect(effectiveFocus([{ groupId: null, mode: 'sheetOpen' }], 'active')).toEqual({
      groupId: null,
      mode: 'foreground',
    });
  });
});
