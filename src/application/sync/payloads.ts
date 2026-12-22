import { gameFromJson, gameToJson, type Game } from '@/domain/models/game';
import { gameSheetFromJson, type GameSheet } from '@/domain/models/gameSheet';
import { groupTypeFromJson, groupTypeToJson } from '@/domain/models/groupType';
import type { Round } from '@/domain/models/round';
import {
  copySheetGroup,
  seriesRefFromJson,
  seriesRefToJson,
  type SheetGroup,
} from '@/domain/models/sheetGroup';
import { substitutionToJson } from '@/domain/models/substitution';
import { bockStackingModeToJson } from '@/domain/scoring/bockStackingMode';
import { specialPointsToJson } from '@/domain/scoring/specialPoints';

/** Abbildung von Spieler-IDs (lokal -> Gruppe bzw. Gruppe -> lokal). */
export type IdMap = ReadonlyMap<string, string>;

/** Server-Limit je Aenderung (UTF-8-Bytes des JSON-Payloads). */
export const MAX_PAYLOAD_BYTES = 16384;

/** Payload ueberschreitet das Server-Limit (sonst 413 limit_exceeded). */
export class PayloadTooLargeError extends Error {
  readonly bytes: number;

  constructor(bytes: number) {
    super(`Payload zu gross: ${bytes} Bytes (Limit ${MAX_PAYLOAD_BYTES})`);
    this.name = 'PayloadTooLargeError';
    this.bytes = bytes;
  }
}

/** Wirft PayloadTooLargeError, wenn das JSON des Payloads > 16384 UTF-8-Bytes hat. */
export function assertPayloadSize(payload: Record<string, unknown>): void {
  const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
  if (bytes > MAX_PAYLOAD_BYTES) throw new PayloadTooLargeError(bytes);
}

/** Eine Spieler-ID ist nicht in der Abbildung enthalten. */
export class UnknownPlayerError extends Error {
  readonly groupPlayerId: string;

  constructor(groupPlayerId: string) {
    super(`Unbekannte Spieler-ID: ${groupPlayerId}`);
    this.name = 'UnknownPlayerError';
    this.groupPlayerId = groupPlayerId;
  }
}

function translate(map: IdMap, id: string): string {
  const mapped = map.get(id);
  if (mapped === undefined) throw new UnknownPlayerError(id);
  return mapped;
}

function translateAll(map: IdMap, ids: readonly unknown[]): string[] {
  return ids.map((id) => translate(map, String(id)));
}

function asRecord(p: unknown, what: string): Record<string, unknown> {
  if (p === null || typeof p !== 'object' || Array.isArray(p)) {
    throw new Error(`Payload ${what} ist kein Objekt`);
  }
  return p as Record<string, unknown>;
}

/** `series` wird immer gesendet (`null` = keine Serie), damit Entfernen andere Geraete erreicht. */
export function groupToPayload(g: SheetGroup): {
  name: string;
  type: string;
  series: Record<string, unknown> | null;
} {
  return { name: g.name, type: groupTypeToJson(g.type), series: seriesRefToJson(g.series) };
}

/**
 * Uebernimmt Name, Typ und Serie aus dem Server-Payload; Ergebnis ist nicht dirty.
 * Fehlt `series` (Payload einer aelteren App), bleibt die lokale Zuordnung erhalten.
 */
export function applyGroupPayload(g: SheetGroup, p: unknown): SheetGroup {
  const rec = asRecord(p, 'group');
  const name = rec['name'];
  const type = rec['type'];
  if (typeof name !== 'string') throw new Error('Payload group.name fehlt');
  if (typeof type !== 'string') throw new Error('Payload group.type fehlt');
  return copySheetGroup(g, {
    name,
    type: groupTypeFromJson(type),
    series: seriesRefFromJson(rec['series']),
    updatedAt: g.updatedAt,
    dirty: false,
  });
}

/** Nur der Name verlaesst das Geraet; Vor- und Nachname bleiben lokal. */
export function playerToPayload(groupName: string): { playerName: string } {
  return { playerName: groupName };
}

export function sheetToPayload(s: GameSheet, toGroup: IdMap): Record<string, unknown> {
  const payload = {
    title: s.title,
    createdAt: s.createdAt.toISOString(),
    playedAt: s.playedAt.toISOString(),
    playerIds: translateAll(toGroup, s.playerIds),
    stackingModeOverride:
      s.stackingModeOverride === null ? null : bockStackingModeToJson(s.stackingModeOverride),
    specialPointsOverride:
      s.specialPointsOverride === null ? null : specialPointsToJson(s.specialPointsOverride),
    substitutions: s.substitutions.map((sub) =>
      substitutionToJson({
        substituteId: translate(toGroup, sub.substituteId),
        mainPlayerId: translate(toGroup, sub.mainPlayerId),
      }),
    ),
  };
  assertPayloadSize(payload);
  return payload;
}

export function sheetFromPayload(
  id: string,
  groupId: string,
  p: unknown,
  toLocal: IdMap,
  games: readonly Game[],
): GameSheet {
  const rec = asRecord(p, 'sheet');
  const playerIds = rec['playerIds'];
  if (!Array.isArray(playerIds)) throw new Error('Payload sheet.playerIds fehlt');
  const subs = Array.isArray(rec['substitutions']) ? rec['substitutions'] : [];
  const localSubs = subs.map((raw) => {
    const e = asRecord(raw, 'sheet.substitutions');
    return substitutionToJson({
      substituteId: translate(toLocal, String(e['substituteId'])),
      mainPlayerId: translate(toLocal, String(e['mainPlayerId'])),
    });
  });
  const createdAt = rec['createdAt'];
  const sheet = gameSheetFromJson({
    id,
    title: rec['title'],
    createdAt,
    playedAt: rec['playedAt'],
    updatedAt: createdAt,
    playerIds: translateAll(toLocal, playerIds),
    rounds: [],
    dirty: false,
    stackingModeOverride: rec['stackingModeOverride'],
    specialPointsOverride: rec['specialPointsOverride'],
    groupId,
    substitutions: localSubs,
  });
  return { ...sheet, rounds: rebuildRounds(games, sheet.playerIds.length === 5 ? 5 : 4) };
}

/** Alle `Game`-Felder ausser der ID (die ist die Entitaets-ID); Spieler-IDs uebersetzt. */
export function gameToPayload(g: Game, toGroup: IdMap): Record<string, unknown> {
  const json = gameToJson(g);
  delete json['id'];
  json['rePlayerIds'] = translateAll(toGroup, g.rePlayerIds);
  json['contraPlayerIds'] = translateAll(toGroup, g.contraPlayerIds);
  json['sittingOutPlayerId'] =
    g.sittingOutPlayerId === null ? null : translate(toGroup, g.sittingOutPlayerId);
  if (g.pointsByPlayerId !== undefined) {
    const points: Record<string, number> = {};
    for (const [k, v] of Object.entries(g.pointsByPlayerId)) points[translate(toGroup, k)] = v;
    json['pointsByPlayerId'] = points;
  }
  assertPayloadSize(json);
  return json;
}

export function gameFromPayload(id: string, p: unknown, toLocal: IdMap): Game {
  const rec = asRecord(p, 'game');
  const json: Record<string, unknown> = { ...rec, id };
  const re = rec['rePlayerIds'];
  const contra = rec['contraPlayerIds'];
  if (Array.isArray(re)) json['rePlayerIds'] = translateAll(toLocal, re);
  if (Array.isArray(contra)) json['contraPlayerIds'] = translateAll(toLocal, contra);
  const out = rec['sittingOutPlayerId'];
  json['sittingOutPlayerId'] = typeof out === 'string' ? translate(toLocal, out) : null;
  const pts = rec['pointsByPlayerId'];
  if (pts !== null && typeof pts === 'object' && !Array.isArray(pts)) {
    const points: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pts)) points[translate(toLocal, k)] = v;
    json['pointsByPlayerId'] = points;
  }
  return gameFromJson(json);
}

/** Bogen mit neu aufgebauten Runden aus `gamesInOrder` (4 bzw. 5 Spiele je Runde). */
export function sheetWithGames(sheet: GameSheet, gamesInOrder: readonly Game[]): GameSheet {
  return { ...sheet, rounds: rebuildRounds(gamesInOrder, sheet.playerIds.length === 5 ? 5 : 4) };
}

/**
 * Bildet Runden aus der Serverreihenfolge: feste Bloecke zu 5 (5 Spieler) bzw. 4 Spielen,
 * unabhaengig von der urspruenglichen Rundenaufteilung (Spec).
 */
export function rebuildRounds(gamesInOrder: readonly Game[], playerCount: 4 | 5): Round[] {
  const size = playerCount === 5 ? 5 : 4;
  const rounds: Round[] = [];
  for (let i = 0; i < gamesInOrder.length; i += size) {
    rounds.push({ index: rounds.length, games: gamesInOrder.slice(i, i + size) });
  }
  return rounds;
}
