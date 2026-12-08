import Constants from 'expo-constants';

export interface AppVersionInfo {
  readonly version: string;
  readonly buildNumber: number | null;
  readonly gitHash: string | null;
}

/** Version aus app.json, Build-Nummer und Git-Hash aus app.config.js (`extra`). */
export function getAppVersionInfo(): AppVersionInfo {
  const config = Constants.expoConfig;
  const extra = config?.extra as Record<string, unknown> | undefined;
  const build = extra?.['buildNumber'];
  const hash = extra?.['gitHash'];
  return {
    version: config?.version ?? 'unknown',
    buildNumber: typeof build === 'number' ? build : null,
    gitHash: typeof hash === 'string' && hash.length > 0 ? hash : null,
  };
}

/** z. B. "0.1.0 · Build 187 (b661f92)". */
export function formatAppVersion(info: AppVersionInfo, buildLabel: string): string {
  let text = info.version;
  if (info.buildNumber !== null) text += ` · ${buildLabel} ${info.buildNumber}`;
  if (info.gitHash !== null) text += ` (${info.gitHash})`;
  return text;
}
