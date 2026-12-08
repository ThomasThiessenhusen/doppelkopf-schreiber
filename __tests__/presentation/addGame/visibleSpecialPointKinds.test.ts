import { visibleSpecialPointKinds } from '@/presentation/screens/addGame/flagSpecs';
import { SPECIAL_POINT_KINDS } from '@/domain/scoring/specialPoints';

describe('visibleSpecialPointKinds', () => {
  test('filtert und haelt die verbindliche Reihenfolge ein', () => {
    expect(visibleSpecialPointKinds(new Set(['karlchen', 'inTheDark']))).toEqual([
      'inTheDark',
      'karlchen',
    ]);
  });

  test('leere Menge -> nichts sichtbar', () => {
    expect(visibleSpecialPointKinds(new Set())).toEqual([]);
  });

  test('alle Sorten -> volle Reihenfolge', () => {
    expect(visibleSpecialPointKinds(new Set(SPECIAL_POINT_KINDS))).toEqual(SPECIAL_POINT_KINDS);
  });
});
