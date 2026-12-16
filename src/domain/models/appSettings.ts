import {
  BockStackingMode,
  bockStackingModeFromJson,
  bockStackingModeToJson,
} from '@/domain/scoring/bockStackingMode';
import {
  type SpecialPointKind,
  specialPointsFromJson,
  specialPointsToJson,
} from '@/domain/scoring/specialPoints';

/** Sprachpräferenz: 'system' folgt OS-Sprache; 'de'/'en' überschreiben manuell. */
export type LanguagePreference = 'system' | 'de' | 'en';

const LANGUAGE_VALUES: readonly LanguagePreference[] = ['system', 'de', 'en'];

function parseLanguage(raw: unknown): LanguagePreference {
  return typeof raw === 'string' && (LANGUAGE_VALUES as readonly string[]).includes(raw)
    ? (raw as LanguagePreference)
    : 'system';
}

/** App-weite Einstellungen, persistiert in einer JSON-Datei. */
export interface AppSettings {
  readonly defaultStackingMode: BockStackingMode;
  readonly language: LanguagePreference;
  /** Standardmaessig deaktivierte Sonderpunkt-Sorten (leer = alle an). */
  readonly disabledSpecialPoints: readonly SpecialPointKind[];
  /** Anzeigename dieses Geraets fuer den Gruppen-Sync (null = nicht gesetzt). */
  readonly displayName: string | null;
}

/** Default fuer Erst-Installationen oder beschaedigte Settings-Datei. */
export const appSettingsFallback: AppSettings = {
  defaultStackingMode: BockStackingMode.sequential,
  language: 'system',
  disabledSpecialPoints: [],
  displayName: null,
};

export function appSettingsToJson(settings: AppSettings): Record<string, unknown> {
  return {
    defaultStackingMode: bockStackingModeToJson(settings.defaultStackingMode),
    language: settings.language,
    disabledSpecialPoints: specialPointsToJson(settings.disabledSpecialPoints),
    displayName: settings.displayName,
  };
}

/**
 * Liest AppSettings aus einer JSON-Map. Unbekannte oder fehlende Felder
 * fallen auf den Fallback zurueck.
 */
export function appSettingsFromJson(json: Record<string, unknown>): AppSettings {
  const rawMode = json['defaultStackingMode'];
  const defaultStackingMode = parseStackingMode(rawMode);
  const language = parseLanguage(json['language']);
  return {
    defaultStackingMode,
    language,
    disabledSpecialPoints: specialPointsFromJson(json['disabledSpecialPoints']),
    displayName: typeof json['displayName'] === 'string' ? json['displayName'] : null,
  };
}

function parseStackingMode(raw: unknown): BockStackingMode {
  if (typeof raw !== 'string') return appSettingsFallback.defaultStackingMode;
  try {
    return bockStackingModeFromJson(raw);
  } catch {
    return appSettingsFallback.defaultStackingMode;
  }
}
