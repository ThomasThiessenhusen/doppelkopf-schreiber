import { createGame, WinnerSide } from '@/domain/models/game';
import { scoreFor } from '@/domain/scoring/scoreCalculator';
import {
  contraAnnounced,
  contraInTheDark,
  reAnnounced,
  reInTheDark,
  selectableFlags,
} from '@/domain/scoring/scoringRules';
import { isFlagBlockedByConflict } from '@/presentation/screens/addGame/flagConflicts';

function game(winner: WinnerSide, flagCodes: string[]) {
  return createGame({
    rePlayerIds: ['p1', 'p2'],
    contraPlayerIds: ['p3', 'p4'],
    winner,
    flagCodes,
  });
}

describe('In the dark', () => {
  test('Re angesagt + in the dark, Re gewinnt: 1 + 2 + 1 = 4', () => {
    const score = scoreFor(game(WinnerSide.re, [reAnnounced.code, reInTheDark.code]));
    expect(score.rePerPlayer).toBe(4);
    expect(score.contraPerPlayer).toBe(-4);
  });

  test('Re angesagt + in the dark, Re verliert: Punkt geht an Kontra (2 + 2 + 1 = 5)', () => {
    const score = scoreFor(game(WinnerSide.contra, [reAnnounced.code, reInTheDark.code]));
    expect(score.contraPerPlayer).toBe(5);
    expect(score.rePerPlayer).toBe(-5);
  });

  test('Kontra angesagt + in the dark, Kontra gewinnt: 2 + 2 + 1 = 5', () => {
    const score = scoreFor(game(WinnerSide.contra, [contraAnnounced.code, contraInTheDark.code]));
    expect(score.contraPerPlayer).toBe(5);
  });

  test('ohne Ansage zaehlt in the dark nicht', () => {
    expect(scoreFor(game(WinnerSide.re, [reInTheDark.code])).rePerPlayer).toBe(1);
    expect(scoreFor(game(WinnerSide.contra, [contraInTheDark.code])).contraPerPlayer).toBe(2);
    // Re-In-the-dark zaehlt nicht durch eine Kontra-Ansage.
    expect(
      scoreFor(game(WinnerSide.re, [contraAnnounced.code, reInTheDark.code])).rePerPlayer,
    ).toBe(3);
  });

  test('UI: erst nach der jeweiligen Ansage waehlbar', () => {
    expect(isFlagBlockedByConflict(reInTheDark, new Set())).toBe(true);
    expect(isFlagBlockedByConflict(reInTheDark, new Set([contraAnnounced.code]))).toBe(true);
    expect(isFlagBlockedByConflict(reInTheDark, new Set([reAnnounced.code]))).toBe(false);
    expect(isFlagBlockedByConflict(contraInTheDark, new Set([contraAnnounced.code]))).toBe(false);
  });

  test('steht als erster Sonderpunkt-Schalter je Seite', () => {
    const re = selectableFlags().filter((f) => f.group === reInTheDark.group);
    const contra = selectableFlags().filter((f) => f.group === contraInTheDark.group);
    expect(re[0]).toBe(reInTheDark);
    expect(contra[0]).toBe(contraInTheDark);
  });
});
