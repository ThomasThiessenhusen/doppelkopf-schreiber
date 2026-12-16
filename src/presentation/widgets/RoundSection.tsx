import { useState } from 'react';
import { View } from 'react-native';
import {
  Button,
  Card,
  Dialog,
  Divider,
  Icon,
  Portal,
  Text,
  TouchableRipple,
  useTheme,
} from 'react-native-paper';

import { type Game, isPointsGame, WinnerSide } from '@/domain/models/game';
import { playerDisplayName, type Player } from '@/domain/models/player';
import type { Round } from '@/domain/models/round';
import { BockLevel } from '@/domain/scoring/bockLevel';
import type { GameScore } from '@/domain/scoring/scoreCalculator';
import { flagByCode } from '@/domain/scoring/scoringRules';
import { useTranslation } from '@/presentation/i18n/useTranslation';

export interface RoundSectionProps {
  round: Round;
  /** Fortlaufende Nummer des ersten Spiels dieser Runde im ganzen Bogen (wie in der Uebersicht). */
  firstGameNumber: number;
  players: readonly Player[];
  scoresByGame: ReadonlyMap<string, GameScore>;
  bockLevelByGame: ReadonlyMap<string, BockLevel>;
  /** Punkte je Spieler pro Spiel; fuer Punkte-Spiele (Papier-Import) die Anzeige. */
  pointsByGame: ReadonlyMap<string, ReadonlyMap<string, number>>;
  onEditGame: (game: Game) => void;
  onDeleteGame: (game: Game) => void;
  /** Abgleich: noch nicht gesendete Spiele ('pending') bzw. Spiele mit offener Entscheidung. */
  marks?: ReadonlyMap<string, 'pending' | 'decision'>;
}

function formatPoints(points: number): string {
  return points > 0 ? `+${points}` : `${points}`;
}

export function RoundSection({
  round,
  firstGameNumber,
  players,
  scoresByGame,
  bockLevelByGame,
  pointsByGame,
  onEditGame,
  onDeleteGame,
  marks,
}: RoundSectionProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  const [deleteTarget, setDeleteTarget] = useState<Game | null>(null);

  function byId(id: string): Player | undefined {
    return players.find((p) => p.id === id);
  }

  function names(ids: readonly string[]): string {
    return ids
      .map((id) => byId(id))
      .filter((p): p is Player => p !== undefined)
      .map(playerDisplayName)
      .join(' & ');
  }

  /** Spielnummer, ggf. mit Markierung fuer offene Abgleich-Eintraege. */
  function numberCell(game: Game, n: number) {
    const mark = marks?.get(game.id);
    return (
      <View style={{ minWidth: 40, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
        <Text variant="bodyLarge">{n}.</Text>
        {mark !== undefined && (
          <Icon
            source={mark === 'decision' ? 'alert-circle' : 'cloud-upload-outline'}
            size={16}
            color={mark === 'decision' ? theme.colors.error : theme.colors.onSurfaceVariant}
          />
        )}
      </View>
    );
  }

  function flagsLabel(codes: readonly string[]): string {
    return codes
      .map((c) => flagByCode(c))
      .filter((f): f is NonNullable<typeof f> => f !== null)
      .map((f) => t(f.labelKey))
      .join(' · ');
  }

  return (
    <Card style={{ marginHorizontal: 12, marginVertical: 6 }}>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 }}>
        <Text variant="titleMedium">{t('sheet.roundTitle', { n: round.index + 1 })}</Text>
      </View>
      <Divider />
      {/* Neueste zuerst; die Spielnummer ist die fortlaufende chronologische (ueber alle Runden). */}
      {round.games
        .map((game, i) => ({ game, i }))
        .reverse()
        .map(({ game, i }) => {
        if (isPointsGame(game)) {
          const pts = pointsByGame.get(game.id);
          const sitting = game.sittingOutPlayerId !== null ? byId(game.sittingOutPlayerId) : null;
          return (
            <TouchableRipple
              key={game.id}
              onPress={() => onEditGame(game)}
              onLongPress={() => setDeleteTarget(game)}
            >
              <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10 }}>
                {numberCell(game, firstGameNumber + i)}
                <View style={{ flex: 1 }}>
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.primary, fontWeight: 'bold' }}
                  >
                    {t('sheet.pointsGameLabel')}
                  </Text>
                  {sitting !== undefined && sitting !== null && (
                    <Text variant="bodySmall">
                      {t('sheet.sittingOut', { name: playerDisplayName(sitting) })}
                    </Text>
                  )}
                  <Text variant="bodyMedium" style={{ fontVariant: ['tabular-nums'] }}>
                    {players
                      .filter((p) => pts?.has(p.id) === true)
                      .map((p) => `${playerDisplayName(p)} ${formatPoints(pts!.get(p.id)!)}`)
                      .join(' · ')}
                  </Text>
                </View>
              </View>
            </TouchableRipple>
          );
        }
        const score = scoresByGame.get(game.id) ?? { rePerPlayer: 0, contraPerPlayer: 0 };
        const level = bockLevelByGame.get(game.id) ?? BockLevel.none;
        const reLabel = game.isSolo ? t('sheet.soloLabel') : t('sheet.reLabel');
        const winnerText =
          game.winner === WinnerSide.re
            ? (game.isSolo ? t('sheet.soloWinner') : t('sheet.reLabel'))
            : t('sheet.kontraWinner');
        const scoreColor = score.rePerPlayer >= 0 ? theme.colors.primary : theme.colors.error;
        const flags = flagsLabel(game.flagCodes);
        const sittingOut = game.sittingOutPlayerId !== null ? byId(game.sittingOutPlayerId) : null;

        return (
          <TouchableRipple
            key={game.id}
            onPress={() => onEditGame(game)}
            onLongPress={() => setDeleteTarget(game)}
          >
            <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 10 }}>
              {numberCell(game, firstGameNumber + i)}
              <View style={{ flex: 1 }}>
                <Text variant="bodyMedium">
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.primary, fontWeight: 'bold' }}
                  >
                    {reLabel}:{' '}
                  </Text>
                  {names(game.rePlayerIds)}
                </Text>
                <Text variant="bodyMedium">
                  <Text
                    variant="bodySmall"
                    style={{ color: theme.colors.error, fontWeight: 'bold' }}
                  >
                    {`${t('sheet.kontraLabel')}: `}
                  </Text>
                  {names(game.contraPlayerIds)}
                </Text>
                {sittingOut !== undefined && sittingOut !== null && (
                  <Text variant="bodySmall">{t('sheet.sittingOut', { name: playerDisplayName(sittingOut) })}</Text>
                )}
                <Text variant="bodySmall" style={{ marginTop: 2 }}>
                  {t('sheet.winnerWins', { side: winnerText })}
                  {flags !== '' ? ` · ${flags}` : ''}
                </Text>
              </View>
              <View style={{ marginLeft: 8, alignItems: 'flex-end' }}>
                {level !== BockLevel.none && (
                  <View
                    style={{
                      backgroundColor: theme.colors.tertiaryContainer,
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 8,
                      marginBottom: 4,
                    }}
                  >
                    <Text
                      variant="labelSmall"
                      style={{ color: theme.colors.onTertiaryContainer, fontWeight: 'bold' }}
                    >
                      {level === BockLevel.double
                        ? t('sheet.bockDoubleSuffix')
                        : t('sheet.bockSingleSuffix')}
                    </Text>
                  </View>
                )}
                <Text
                  variant="titleMedium"
                  style={{ color: scoreColor, fontVariant: ['tabular-nums'] }}
                >
                  {formatPoints(score.rePerPlayer)}
                </Text>
                {game.isSolo && (
                  <Text
                    variant="bodySmall"
                    style={{
                      color: theme.colors.onSurfaceVariant,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {t('sheet.contraPerPlayer', { points: formatPoints(score.contraPerPlayer) })}
                  </Text>
                )}
              </View>
            </View>
          </TouchableRipple>
        );
      })}

      <Portal>
        <Dialog visible={deleteTarget !== null} onDismiss={() => setDeleteTarget(null)}>
          <Dialog.Title>{t('sheet.deleteGameTitle')}</Dialog.Title>
          <Dialog.Actions>
            <Button onPress={() => setDeleteTarget(null)}>{t('common.cancel')}</Button>
            <Button
              mode="contained-tonal"
              onPress={() => {
                const target = deleteTarget;
                setDeleteTarget(null);
                if (target !== null) onDeleteGame(target);
              }}
            >
              {t('common.delete')}
            </Button>
          </Dialog.Actions>
        </Dialog>
      </Portal>
    </Card>
  );
}
