import { useEffect, useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ActivityIndicator, SegmentedButtons, Switch, Text, useTheme } from 'react-native-paper';

import { usePlayerListStore } from '@/application/stores/playerListStore';
import { useSettingsStore } from '@/application/stores/settingsStore';
import { useSheetGroupListStore } from '@/application/stores/sheetGroupListStore';
import { useSheetListStore } from '@/application/stores/sheetListStore';
import { appSettingsFallback } from '@/domain/models/appSettings';
import { createPlayerLookup } from '@/domain/models/playerLookup';
import { findSeries } from '@/domain/models/series';
import { calculateSeriesBreakdown, type SeriesRow } from '@/domain/scoring/seriesBreakdown';
import { useTranslation } from '@/presentation/i18n/useTranslation';

type Metric = 'placement' | 'points' | 'soli';

const ROW_HEIGHT = 40;
const NAME_COL_WIDTH = 110;
const VALUE_COL_WIDTH = 72;
const TOTAL_COL_WIDTH = 64;

/** Statistik einer Serie: Spieler × Saisons/Turniere mit Summe. */
export function SeriesStatsScreen({ seriesId }: { seriesId: string }) {
  const { t } = useTranslation();
  const theme = useTheme();

  const groupsLoading = useSheetGroupListStore((s) => s.loading);
  const groups = useSheetGroupListStore((s) => s.groups);
  const refreshGroups = useSheetGroupListStore((s) => s.refresh);
  const sheetsLoading = useSheetListStore((s) => s.loading);
  const sheets = useSheetListStore((s) => s.sheets);
  const refreshSheets = useSheetListStore((s) => s.refresh);
  const settingsState = useSettingsStore((s) => s.state);
  const loadSettings = useSettingsStore((s) => s.load);
  const pool = usePlayerListStore((s) => s.players);
  const refreshPool = usePlayerListStore((s) => s.refresh);

  useEffect(() => {
    void refreshGroups();
    void refreshSheets();
    void loadSettings();
    void refreshPool();
  }, [refreshGroups, refreshSheets, loadSettings, refreshPool]);

  const [metric, setMetric] = useState<Metric>('placement');
  // Default an, wie in der Gruppen-Rangliste (nicht persistiert).
  const [applySubstitutions, setApplySubstitutions] = useState(true);

  const series = useMemo(() => findSeries(groups, seriesId), [groups, seriesId]);
  const settings = settingsState.status === 'data' ? settingsState.value : appSettingsFallback;

  const memberIds = useMemo(
    () => new Set(series?.groups.map((g) => g.id) ?? []),
    [series],
  );
  const hasSubstitutions = sheets.some(
    (s) => s.groupId !== null && memberIds.has(s.groupId) && s.substitutions.length > 0,
  );

  const breakdown = useMemo(() => {
    if (series === null) return null;
    return calculateSeriesBreakdown({
      groups: series.groups,
      sheets,
      defaultMode: settings.defaultStackingMode,
      lookup: createPlayerLookup(pool),
      applySubstitutions,
    });
  }, [series, sheets, settings.defaultStackingMode, pool, applySubstitutions]);

  if (groupsLoading || sheetsLoading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }

  if (series === null || breakdown === null) {
    return (
      <View style={{ flex: 1, padding: 24, justifyContent: 'center' }}>
        <Text>{t('groups.series.stats.notFound')}</Text>
      </View>
    );
  }

  const rows: readonly SeriesRow[] =
    metric === 'placement'
      ? breakdown.placementPoints
      : metric === 'points'
        ? breakdown.totalPoints
        : breakdown.wonSoli;

  const format = (v: number): string => (metric === 'points' && v > 0 ? `+${v}` : `${v}`);
  const colorFor = (v: number): string | undefined => {
    if (metric !== 'points') return undefined;
    if (v > 0) return theme.colors.primary;
    if (v < 0) return theme.colors.error;
    return undefined;
  };
  const divider = { borderBottomWidth: 1, borderBottomColor: 'rgba(0,0,0,0.08)' };
  const headerStyle = { height: ROW_HEIGHT, justifyContent: 'center' as const, ...divider };
  const cellStyle = { height: ROW_HEIGHT, justifyContent: 'center' as const, ...divider };
  const numberText = { textAlign: 'right' as const, fontVariant: ['tabular-nums' as const] };

  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Text variant="titleLarge">{series.name}</Text>
      <SegmentedButtons
        value={metric}
        onValueChange={(v) => setMetric(v as Metric)}
        buttons={[
          { value: 'placement', label: t('groups.series.stats.metricPlacement') },
          { value: 'points', label: t('groups.series.stats.metricPoints') },
          { value: 'soli', label: t('groups.series.stats.metricSoli') },
        ]}
      />
      {hasSubstitutions && (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text variant="bodyLarge">{t('groups.rankings.applySubstitutions')}</Text>
          <Switch value={applySubstitutions} onValueChange={setApplySubstitutions} />
        </View>
      )}

      {rows.length === 0 ? (
        <Text variant="bodyMedium" style={{ textAlign: 'center', marginTop: 24 }}>
          {t('groups.series.stats.empty')}
        </Text>
      ) : (
        <View style={{ flexDirection: 'row' }}>
          {/* Feste Namensspalte */}
          <View style={{ width: NAME_COL_WIDTH }}>
            <View style={headerStyle}>
              <Text variant="labelLarge">{t('groups.series.stats.player')}</Text>
            </View>
            {rows.map((r) => (
              <View key={r.playerId} style={[cellStyle, { flexDirection: 'row', gap: 6 }]}>
                <Text style={{ fontVariant: ['tabular-nums'], fontWeight: '600', alignSelf: 'center' }}>
                  {r.rank}.
                </Text>
                <Text numberOfLines={1} style={{ flex: 1, alignSelf: 'center' }}>
                  {r.displayName}
                </Text>
              </View>
            ))}
          </View>

          {/* Saisons/Turniere: horizontal scrollbar */}
          <ScrollView horizontal style={{ flex: 1 }} nestedScrollEnabled>
            <View>
              <View style={{ flexDirection: 'row' }}>
                {breakdown.columns.map((c) => (
                  <View key={c.groupId} style={[headerStyle, { width: VALUE_COL_WIDTH, paddingHorizontal: 4 }]}>
                    <Text variant="labelMedium" numberOfLines={2} style={{ textAlign: 'right' }}>
                      {c.name}
                    </Text>
                  </View>
                ))}
              </View>
              {rows.map((r) => (
                <View key={r.playerId} style={{ flexDirection: 'row' }}>
                  {r.cells.map((v, i) => (
                    <View
                      key={breakdown.columns[i]?.groupId ?? i}
                      style={[cellStyle, { width: VALUE_COL_WIDTH, paddingHorizontal: 4 }]}
                    >
                      <Text
                        style={[
                          numberText,
                          { color: v === null ? theme.colors.onSurfaceVariant : colorFor(v) },
                        ]}
                      >
                        {v === null ? t('groups.series.stats.notPlayed') : format(v)}
                      </Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>

          {/* Feste Summenspalte */}
          <View style={{ width: TOTAL_COL_WIDTH }}>
            <View style={headerStyle}>
              <Text variant="labelLarge" style={{ textAlign: 'right' }}>
                {t('groups.series.stats.total')}
              </Text>
            </View>
            {rows.map((r) => (
              <View key={r.playerId} style={cellStyle}>
                <Text style={[numberText, { fontWeight: 'bold', color: colorFor(r.total) }]}>
                  {format(r.total)}
                </Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </ScrollView>
  );
}
