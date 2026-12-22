import { GroupType } from '@/domain/models/groupType';
import { findSeries, seriesOverview } from '@/domain/models/series';
import {
  copySheetGroup,
  sheetGroupFromJson,
  sheetGroupToJson,
  type SheetGroup,
} from '@/domain/models/sheetGroup';

function group(id: string, opts: Partial<SheetGroup> = {}): SheetGroup {
  return {
    id,
    name: id,
    type: GroupType.season,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    dirty: false,
    ...opts,
  };
}

describe('SheetGroup.series', () => {
  test('JSON-Roundtrip mit Serie', () => {
    const g = group('g1', { series: { id: 's1', name: 'Donnerstag' } });
    const json = sheetGroupToJson(g);
    expect(json['series']).toEqual({ id: 's1', name: 'Donnerstag' });
    expect(sheetGroupFromJson(json).series).toEqual({ id: 's1', name: 'Donnerstag' });
  });

  test('JSON ohne Serie (alte Datei) und mit null -> keine Serie', () => {
    const json = sheetGroupToJson(group('g1'));
    expect(json['series']).toBeNull();
    expect(sheetGroupFromJson(json).series).toBeUndefined();
    const { series: _drop, ...old } = json;
    expect(sheetGroupFromJson(old).series).toBeUndefined();
  });

  test('copySheetGroup: series auslassen behaelt, null entfernt', () => {
    const g = group('g1', { series: { id: 's1', name: 'A' } });
    expect(copySheetGroup(g, { name: 'x' }).series).toEqual({ id: 's1', name: 'A' });
    expect(copySheetGroup(g, { series: null }).series).toBeUndefined();
    expect(copySheetGroup(g, { series: { id: 's2', name: 'B' } }).series).toEqual({
      id: 's2',
      name: 'B',
    });
  });
});

describe('seriesOverview', () => {
  test('fasst Gruppen je Serie zusammen; Name aus der zuletzt geaenderten Gruppe', () => {
    const groups = [
      group('g2026', {
        series: { id: 's1', name: 'Donnerstagsrunde' },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-06-01T00:00:00.000Z'),
      }),
      group('g2025', {
        series: { id: 's1', name: 'Donnerstag' },
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-06-01T00:00:00.000Z'),
      }),
      group('lose'),
      group('turnier', { type: GroupType.tournament, series: { id: 's0', name: 'Alpha' } }),
    ];
    const overview = seriesOverview(groups);
    expect(overview.map((s) => s.name)).toEqual(['Alpha', 'Donnerstagsrunde']);
    expect(overview[1]!.groups.map((g) => g.id)).toEqual(['g2025', 'g2026']);
    expect(findSeries(groups, 's1')?.groups).toHaveLength(2);
    expect(findSeries(groups, 'gibtsnicht')).toBeNull();
  });
});
