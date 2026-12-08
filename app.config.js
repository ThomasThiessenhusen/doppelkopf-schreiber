// Dynamische Expo-Konfiguration: ergaenzt app.json um eine Build-Nummer aus dem Git-Stand.
// Windows (Android) und macOS (iOS) kommen beim gleichen Commit auf dieselbe Build-Nummer.
// Version ("version") bleibt manuell in app.json gepflegt.
const { execFileSync } = require('node:child_process');

function git(args) {
  try {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
  } catch {
    return null;
  }
}

// Anzahl Commits des aktuellen Stands; ohne Git (z. B. ZIP-Download) Fallback 1.
const countRaw = git(['rev-list', '--count', 'HEAD']);
const buildNumber = countRaw !== null && /^\d+$/.test(countRaw) ? Number(countRaw) : 1;
const gitHash = git(['rev-parse', '--short', 'HEAD']);

module.exports = ({ config }) => ({
  ...config,
  ios: { ...config.ios, buildNumber: String(buildNumber) },
  android: { ...config.android, versionCode: buildNumber },
  extra: { ...config.extra, buildNumber, gitHash },
});
