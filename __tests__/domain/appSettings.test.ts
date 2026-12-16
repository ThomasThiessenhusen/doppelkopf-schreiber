import {
  appSettingsFallback,
  appSettingsFromJson,
  appSettingsToJson,
  type AppSettings,
} from '@/domain/models/appSettings';
import { BockStackingMode } from '@/domain/scoring/bockStackingMode';

describe('AppSettings', () => {
  test('Default ist sequential', () => {
    expect(appSettingsFallback.defaultStackingMode).toBe(BockStackingMode.sequential);
  });

  test('JSON-Roundtrip erhaelt defaultStackingMode', () => {
    const settings: AppSettings = {
      defaultStackingMode: BockStackingMode.doppelbock,
      language: 'system',
      disabledSpecialPoints: [],
      displayName: null,
    };
    const restored = appSettingsFromJson(appSettingsToJson(settings));
    expect(restored.defaultStackingMode).toBe(BockStackingMode.doppelbock);
  });

  test('JSON-Roundtrip erhaelt defaultStackingMode off (ohne Bock)', () => {
    const settings: AppSettings = {
      defaultStackingMode: BockStackingMode.off,
      disabledSpecialPoints: [],
      language: 'system',
      displayName: null,
    };
    const restored = appSettingsFromJson(appSettingsToJson(settings));
    expect(restored.defaultStackingMode).toBe(BockStackingMode.off);
  });

  test('fromJson mit unbekannten Feldern faellt auf Defaults zurueck', () => {
    const settings = appSettingsFromJson({});
    expect(settings.defaultStackingMode).toBe(BockStackingMode.sequential);
  });

  test('disabledSpecialPoints: Default leer, Roundtrip, fehlendes Feld -> leer', () => {
    expect(appSettingsFallback.disabledSpecialPoints).toEqual([]);
    expect(appSettingsFromJson({}).disabledSpecialPoints).toEqual([]);
    const settings: AppSettings = {
      ...appSettingsFallback,
      disabledSpecialPoints: ['inTheDark', 'dulleGefangen'],
    };
    expect(
      appSettingsFromJson(appSettingsToJson(settings)).disabledSpecialPoints,
    ).toEqual(['inTheDark', 'dulleGefangen']);
  });

  test('Default-Sprache ist system', () => {
    expect(appSettingsFallback.language).toBe('system');
  });

  test('JSON-Roundtrip erhaelt language', () => {
    const settings: AppSettings = {
      disabledSpecialPoints: [],
      defaultStackingMode: BockStackingMode.sequential,
      language: 'en',
      displayName: null,
    };
    const restored = appSettingsFromJson(appSettingsToJson(settings));
    expect(restored.language).toBe('en');
  });

  test('fromJson ohne displayName -> null, Roundtrip erhaelt ihn', () => {
    expect(appSettingsFromJson({}).displayName).toBeNull();
    const s: AppSettings = { ...appSettingsFallback, displayName: 'Anna' };
    expect(appSettingsFromJson(appSettingsToJson(s)).displayName).toBe('Anna');
  });

  test('fromJson ohne language-Feld faellt auf system zurueck', () => {
    const settings = appSettingsFromJson({
      defaultStackingMode: 'sequential',
    });
    expect(settings.language).toBe('system');
  });

  test('fromJson mit unbekanntem language-Wert faellt auf system zurueck', () => {
    const settings = appSettingsFromJson({
      defaultStackingMode: 'sequential',
      language: 'klingon',
    });
    expect(settings.language).toBe('system');
  });
});
