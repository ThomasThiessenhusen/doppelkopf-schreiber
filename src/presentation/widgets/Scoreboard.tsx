import { useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Card, Icon, SegmentedButtons, Text, useTheme } from 'react-native-paper';

import type { Player } from '@/domain/models/player';
import { playerDisplayName } from '@/domain/models/player';
import { BockLevel } from '@/domain/scoring/bockLevel';
import { useTranslation } from '@/presentation/i18n/useTranslation';
import { FONT_SCALE } from '@/presentation/theme/theme';

const ROW_HEIGHT = 28;
const NBSP = ' ';
const NUMBER_COL_MIN_WIDTH = 16;

/**
 * Grobe Breitenschaetzung (bodySmall, 12 * FONT_SCALE) fuer die Spielnummer-Spalte,
 * damit sie nur so breit ist wie noetig. Ziffern ~0.56em, Leerraum ~0.26em, Buchstaben ~0.7em.
 */
function estimateTextWidth(text: string): number {
  const em = 12 * FONT_SCALE;
  let w = 0;
  for (const ch of text) {
    if (ch >= '0' && ch <= '9') w += 0.56 * em;
    else if (ch === NBSP || ch === ' ') w += 0.26 * em;
    else w += 0.7 * em;
  }
  return Math.ceil(w) + 2;
}
const VISIBLE_ROWS = 8;

/** `games`: Punkte je Spiel; `running`: laufende Summe nach jedem Spiel. */
type ScoreboardView = 'games' | 'running';

export interface ScoreboardProps {
  players: readonly Player[];
  /** Punkte pro Spieler aufsummiert ueber den ganzen Bogen. */
  totalsByPlayerId: ReadonlyMap<string, number>;
  /**
   * Punkte pro Spiel (Insertion-Order = chronologisch): innere Map ist
   * playerId → points fuer dieses Spiel. Spieler-IDs muessen mit `players`
   * konsistent sein; aussetzende Spieler haben Wert 0 mit Marker im
   * `sittingOutByGame`.
   */
  pointsByGame: readonly {
    gameId: string;
    pointsByPlayerId: ReadonlyMap<string, number>;
    sittingOutPlayerId: string | null;
    /** Bock-Niveau des Spiels; fehlt = kein Bock. */
    bockLevel?: BockLevel;
  }[];
}

function formatPoints(points: number): string {
  return points > 0 ? `+${points}` : `${points}`;
}

export function Scoreboard({ players, totalsByPlayerId, pointsByGame }: ScoreboardProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [view, setView] = useState<ScoreboardView>('games');
  const scrollRef = useRef<ScrollView>(null);

  let crossSum = 0;
  for (const v of totalsByPlayerId.values()) crossSum += v;
  const crossSumOk = crossSum === 0;

  // Laufende Summe je Spieler nach jedem Spiel (aussetzende Spieler: Wert 0 → Summe unveraendert).
  const runningByGame: Map<string, number>[] = [];
  const running = new Map<string, number>();
  for (const row of pointsByGame) {
    for (const p of players) {
      running.set(p.id, (running.get(p.id) ?? 0) + (row.pointsByPlayerId.get(p.id) ?? 0));
    }
    runningByGame.push(new Map(running));
  }

  // Spielnummer (+ Bock-Kuerzel) je Zeile; Leerzeichen ist geschuetzt, damit nichts umbricht.
  const numberLabels = pointsByGame.map((row, idx) => {
    const bock =
      row.bockLevel === BockLevel.single
        ? t('sheet.bockSingleShort')
        : row.bockLevel === BockLevel.double
          ? t('sheet.bockDoubleShort')
          : '';
    return bock === '' ? `${idx + 1}` : `${idx + 1}${NBSP}${bock}`;
  });
  const numberColWidth = Math.max(
    NUMBER_COL_MIN_WIDTH,
    ...numberLabels.map((label) => estimateTextWidth(label)),
  );

  function colorForPoints(points: number): string | undefined {
    if (points > 0) return theme.colors.primary;
    if (points < 0) return theme.colors.error;
    return undefined;
  }

  return (
    <Card style={{ marginHorizontal: 12, marginVertical: 8 }}>
      <Card.Content>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
          <Text variant="titleMedium" style={{ flex: 1 }}>
            {t('sheet.scoreboardTitle')}
          </Text>
          {!crossSumOk && (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: theme.colors.errorContainer,
                paddingHorizontal: 8,
                paddingVertical: 4,
                borderRadius: 8,
                gap: 4,
              }}
            >
              <Icon source="alert-outline" size={16} color={theme.colors.onErrorContainer} />
              <Text
                style={{
                  fontSize: Math.round(12 * FONT_SCALE),
                  color: theme.colors.onErrorContainer,
                }}
              >
                {t('sheet.scoreboardCrossSum', { sum: crossSum })}
              </Text>
            </View>
          )}
        </View>

        <SegmentedButtons
          density="small"
          value={view}
          onValueChange={(v) => setView(v as ScoreboardView)}
          buttons={[
            { value: 'games', label: t('sheet.viewPerGame') },
            { value: 'running', label: t('sheet.viewRunning') },
          ]}
          style={{ marginBottom: 8 }}
        />

        {/* Header */}
        <View style={{ flexDirection: 'row', paddingVertical: 6 }}>
          <View style={{ width: numberColWidth }} />
          {players.map((p) => (
            <View key={p.id} style={{ flex: 1 }}>
              <Text
                variant="bodyMedium"
                numberOfLines={1}
                style={{ textAlign: 'right', paddingRight: 4 }}
              >
                {playerDisplayName(p)}
              </Text>
            </View>
          ))}
        </View>
        <View style={{ height: 1, backgroundColor: 'rgba(0,0,0,0.08)' }} />

        {/* Game rows — internal scroll fuer lange Spielbogen */}
        <ScrollView
          ref={scrollRef}
          style={{ maxHeight: ROW_HEIGHT * VISIBLE_ROWS }}
          nestedScrollEnabled
          // Standardmaessig das letzte Spiel zeigen: beim Oeffnen und wenn Spiele
          // hinzukommen/wegfallen (Inhaltshoehe aendert sich) ans Ende scrollen.
          onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
        >
          {pointsByGame.map((row, idx) => (
            <View
              key={row.gameId}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                paddingVertical: 4,
                backgroundColor:
                  row.bockLevel !== undefined && row.bockLevel !== BockLevel.none
                    ? theme.colors.tertiaryContainer
                    : undefined,
              }}
            >
              <View style={{ width: numberColWidth }}>
                <Text
                  variant="bodySmall"
                  style={{
                    textAlign: 'right',
                    color: theme.colors.onSurfaceVariant,
                    fontVariant: ['tabular-nums'],
                  }}
                >
                  {numberLabels[idx]}
                </Text>
              </View>
              {players.map((p) => {
                const isSittingOut = p.id === row.sittingOutPlayerId;
                const points = row.pointsByPlayerId.get(p.id) ?? 0;
                const color = isSittingOut ? theme.colors.onSurfaceVariant : colorForPoints(points);
                const runningTotal = runningByGame[idx]?.get(p.id) ?? 0;
                const shown = view === 'running' ? runningTotal : points;
                const shownColor =
                  view === 'running'
                    ? isSittingOut
                      ? theme.colors.onSurfaceVariant
                      : colorForPoints(runningTotal)
                    : color;
                return (
                  <View
                    key={p.id}
                    style={{
                      flex: 1,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'flex-end',
                      paddingRight: 4,
                    }}
                  >
                    <Text
                      variant="bodyMedium"
                      style={{
                        minWidth: 34,
                        textAlign: 'right',
                        fontVariant: ['tabular-nums'],
                        color: shownColor,
                      }}
                    >
                      {isSittingOut && view === 'games' ? '—' : formatPoints(shown)}
                    </Text>
                  </View>
                );
              })}
            </View>
          ))}
        </ScrollView>

        {pointsByGame.length > 0 && (
          <View style={{ height: 1, backgroundColor: 'rgba(0,0,0,0.08)', marginTop: 4 }} />
        )}

        {/* Totals */}
        <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}>
          <View style={{ width: numberColWidth }}>
            <Text variant="titleMedium" style={{ textAlign: 'right' }}>
              Σ
            </Text>
          </View>
          {players.map((p) => {
            const total = totalsByPlayerId.get(p.id) ?? 0;
            return (
              <View key={p.id} style={{ flex: 1 }}>
                <Text
                  variant="titleMedium"
                  style={{
                    textAlign: 'right',
                    paddingRight: 4,
                    fontWeight: 'bold',
                    fontVariant: ['tabular-nums'],
                    color: colorForPoints(total),
                  }}
                >
                  {formatPoints(total)}
                </Text>
              </View>
            );
          })}
        </View>
      </Card.Content>
    </Card>
  );
}
