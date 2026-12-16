import { appSettingsFromJson, type AppSettings } from '@/domain/models/appSettings';
import { gameSheetFromJson } from '@/domain/models/gameSheet';
import { playerFromJson } from '@/domain/models/player';
import { sheetGroupFromJson } from '@/domain/models/sheetGroup';
import {
  APP_TAG,
  SUPPORTED_FORMAT_VERSIONS,
  type ExportEnvelope,
  type ExportKind,
  type SyncGroupBackup,
} from '@/application/export/exportTypes';

export class ParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParseError';
  }
}

export interface ParsedExportFile {
  readonly envelope: ExportEnvelope;
}

export function parseExportFile(rawText: string): ParsedExportFile {
  let json: unknown;
  try {
    json = JSON.parse(rawText);
  } catch (e) {
    throw new ParseError(`Datei ist kein gueltiges JSON: ${(e as Error).message}`);
  }
  if (!isObject(json)) {
    throw new ParseError('Datei ist kein JSON-Objekt.');
  }
  if (json['app'] !== APP_TAG) {
    throw new ParseError(
      `Unbekanntes app-Feld: ${String(json['app'])} (erwartet ${APP_TAG}).`,
    );
  }
  const formatVersion = json['formatVersion'];
  if (typeof formatVersion !== 'number' || !SUPPORTED_FORMAT_VERSIONS.includes(formatVersion)) {
    throw new ParseError(
      `Unbekannte formatVersion: ${String(formatVersion)} (unterstuetzt: ${SUPPORTED_FORMAT_VERSIONS.join(', ')}).`,
    );
  }
  const kind = json['kind'];
  if (kind !== 'sheet' && kind !== 'group' && kind !== 'backup') {
    throw new ParseError(`Unbekanntes kind-Feld: ${String(kind)}.`);
  }
  const payload = json['payload'];
  if (!isObject(payload)) {
    throw new ParseError('Payload fehlt oder ist kein Objekt.');
  }

  const players = readArray(payload['players']).map(playerFromJson);
  const sheets = readArray(payload['sheets']).map(gameSheetFromJson);
  const groups = readArray(payload['groups']).map(sheetGroupFromJson);
  const settings = readSettings(payload['settings']);
  // Verbindungen gibt es nur im Backup; in Bogen-/Gruppen-Dateien werden sie ignoriert.
  const syncGroups = kind === 'backup' ? readSyncGroups(payload['syncGroups']) : undefined;

  validatePerKind(kind, {
    sheets: sheets.length,
    groups: groups.length,
    hasSettings: settings !== null,
  });

  const exportedAt =
    typeof json['exportedAt'] === 'string' ? json['exportedAt'] : new Date(0).toISOString();
  const exportedFromAppVersion =
    typeof json['exportedFromAppVersion'] === 'string'
      ? json['exportedFromAppVersion']
      : 'unknown';

  return {
    envelope: {
      app: APP_TAG,
      formatVersion,
      kind,
      exportedAt,
      exportedFromAppVersion,
      payload: {
        players,
        sheets,
        groups,
        settings,
        ...(syncGroups !== undefined ? { syncGroups } : {}),
      },
    },
  };
}

function validatePerKind(
  kind: ExportKind,
  counts: { sheets: number; groups: number; hasSettings: boolean },
): void {
  switch (kind) {
    case 'sheet':
      if (counts.sheets !== 1)
        throw new ParseError(
          `kind=sheet muss genau einen Bogen enthalten, hat ${counts.sheets}.`,
        );
      if (counts.groups !== 0)
        throw new ParseError(
          `kind=sheet darf keine Gruppen enthalten, hat ${counts.groups}.`,
        );
      if (counts.hasSettings)
        throw new ParseError('kind=sheet darf keine Settings enthalten.');
      break;
    case 'group':
      if (counts.groups !== 1)
        throw new ParseError(
          `kind=group muss genau eine Gruppe enthalten, hat ${counts.groups}.`,
        );
      if (counts.hasSettings)
        throw new ParseError('kind=group darf keine Settings enthalten.');
      break;
    case 'backup':
      if (!counts.hasSettings) throw new ParseError('kind=backup muss Settings enthalten.');
      break;
  }
}

function readArray(v: unknown): readonly Record<string, unknown>[] {
  if (!Array.isArray(v)) return [];
  return v.filter((entry): entry is Record<string, unknown> => isObject(entry));
}

function readSyncGroups(v: unknown): readonly SyncGroupBackup[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: SyncGroupBackup[] = [];
  for (const e of readArray(v)) {
    const links = e['playerLinks'];
    if (typeof e['groupId'] !== 'string' || typeof e['groupKey'] !== 'string') continue;
    out.push({
      groupId: e['groupId'],
      groupKey: e['groupKey'],
      adminToken: typeof e['adminToken'] === 'string' ? e['adminToken'] : null,
      playerLinks: isObject(links) ? (links as SyncGroupBackup['playerLinks']) : {},
    });
  }
  return out;
}

function readSettings(v: unknown): AppSettings | null {
  if (!isObject(v)) return null;
  return appSettingsFromJson(v);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
