import type { GameSheet } from '@/domain/models/gameSheet';
import {
  contraDoppelkopf1,
  contraDoppelkopf2,
  contraDoppelkopf3,
  contraDoppelkopf4,
  contraDulleGefangen,
  contraFuchs1,
  contraFuchs2,
  contraFuchsLetzterStich,
  contraInTheDark,
  contraKarlchen,
  contraKarlchenGefangen,
  reDoppelkopf1,
  reDoppelkopf2,
  reDoppelkopf3,
  reDoppelkopf4,
  reDulleGefangen,
  reFuchs1,
  reFuchs2,
  reFuchsLetzterStich,
  reInTheDark,
  reKarlchen,
  reKarlchenGefangen,
} from '@/domain/scoring/scoringRules';

/** Sorten von Sonderpunkten, die als Ganzes (Re und Kontra) ein-/ausgeschaltet werden. */
export type SpecialPointKind =
  | 'inTheDark'
  | 'doppelkopf'
  | 'fuchsGefangen'
  | 'fuchsLetzterStich'
  | 'karlchen'
  | 'karlchenGefangen'
  | 'dulleGefangen';

/** Verbindliche Reihenfolge — in Erfassung, Einstellungen und Bogen-Dialog. */
export const SPECIAL_POINT_KINDS: readonly SpecialPointKind[] = [
  'inTheDark',
  'doppelkopf',
  'fuchsGefangen',
  'fuchsLetzterStich',
  'karlchen',
  'karlchenGefangen',
  'dulleGefangen',
];

interface SideCodes {
  readonly re: readonly string[];
  readonly contra: readonly string[];
}

const CODES: Readonly<Record<SpecialPointKind, SideCodes>> = {
  inTheDark: { re: [reInTheDark.code], contra: [contraInTheDark.code] },
  doppelkopf: {
    re: [reDoppelkopf1, reDoppelkopf2, reDoppelkopf3, reDoppelkopf4].map((f) => f.code),
    contra: [contraDoppelkopf1, contraDoppelkopf2, contraDoppelkopf3, contraDoppelkopf4].map(
      (f) => f.code,
    ),
  },
  fuchsGefangen: {
    re: [reFuchs1.code, reFuchs2.code],
    contra: [contraFuchs1.code, contraFuchs2.code],
  },
  fuchsLetzterStich: { re: [reFuchsLetzterStich.code], contra: [contraFuchsLetzterStich.code] },
  karlchen: { re: [reKarlchen.code], contra: [contraKarlchen.code] },
  karlchenGefangen: { re: [reKarlchenGefangen.code], contra: [contraKarlchenGefangen.code] },
  dulleGefangen: { re: [reDulleGefangen.code], contra: [contraDulleGefangen.code] },
};

const KIND_BY_CODE: ReadonlyMap<string, SpecialPointKind> = new Map(
  SPECIAL_POINT_KINDS.flatMap((kind) =>
    [...CODES[kind].re, ...CODES[kind].contra].map((code) => [code, kind] as const),
  ),
);

/** Flag-Codes einer Sorte, getrennt nach Seite (Stufenketten in Reihenfolge der Stufen). */
export function specialPointCodes(kind: SpecialPointKind): SideCodes {
  return CODES[kind];
}

/** Sorte, zu der ein Flag-Code gehoert; Ansagen und Stufen gehoeren zu keiner Sorte. */
export function kindOfFlagCode(code: string): SpecialPointKind | null {
  return KIND_BY_CODE.get(code) ?? null;
}

/** Sorten, die in irgendeinem Spiel des Bogens vorkommen. */
export function usedSpecialPoints(sheet: GameSheet): ReadonlySet<SpecialPointKind> {
  const used = new Set<SpecialPointKind>();
  for (const round of sheet.rounds) {
    for (const game of round.games) {
      for (const code of game.flagCodes) {
        const kind = kindOfFlagCode(code);
        if (kind !== null) used.add(kind);
      }
    }
  }
  return used;
}

/**
 * In der Erfassung auswaehlbare Sorten: im Bogen verwendet ODER vom Bogen-Wert
 * (sonst App-Standard) erlaubt. Verwendete Sorten lassen sich so nie abschalten.
 */
export function enabledSpecialPoints(
  sheet: GameSheet,
  defaultDisabled: readonly SpecialPointKind[],
): ReadonlySet<SpecialPointKind> {
  const disabled = new Set(sheet.specialPointsOverride ?? defaultDisabled);
  const enabled = new Set(SPECIAL_POINT_KINDS.filter((k) => !disabled.has(k)));
  for (const kind of usedSpecialPoints(sheet)) enabled.add(kind);
  return enabled;
}

/**
 * Rohe Einstellung eines Bogens (Override, sonst App-Standard) — ohne die
 * "verwendet"-Sperre. Ausgangswert fuer den Bogen-Dialog, damit "Anwenden"
 * ohne Aenderung den Bogen nicht festschreibt.
 */
export function rawDisabledSpecialPoints(
  sheet: GameSheet,
  defaultDisabled: readonly SpecialPointKind[],
): readonly SpecialPointKind[] {
  return sheet.specialPointsOverride ?? defaultDisabled;
}

/** Liest eine Liste deaktivierter Sorten; Unbekanntes und Duplikate fallen weg. */
export function specialPointsFromJson(raw: unknown): readonly SpecialPointKind[] {
  if (!Array.isArray(raw)) return [];
  const given = new Set(raw.filter((v): v is string => typeof v === 'string'));
  return SPECIAL_POINT_KINDS.filter((k) => given.has(k));
}

export function specialPointsToJson(kinds: readonly SpecialPointKind[]): string[] {
  return SPECIAL_POINT_KINDS.filter((k) => kinds.includes(k));
}

/** Bogen-Override fuer eine Auswahl: `null`, wenn sie dem App-Standard entspricht. */
export function overrideFor(
  chosenDisabled: readonly SpecialPointKind[],
  defaultDisabled: readonly SpecialPointKind[],
): readonly SpecialPointKind[] | null {
  const chosen = SPECIAL_POINT_KINDS.filter((k) => chosenDisabled.includes(k));
  const standard = SPECIAL_POINT_KINDS.filter((k) => defaultDisabled.includes(k));
  const same = chosen.length === standard.length && chosen.every((k, i) => k === standard[i]);
  return same ? null : chosen;
}
