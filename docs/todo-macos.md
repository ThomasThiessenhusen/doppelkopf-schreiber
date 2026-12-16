# Offene Schritte auf dem Mac (iOS-Umgebung)

Stand: 2026-12-17. Entstanden auf dem Windows-Rechner; hier nacharbeiten und erledigte Punkte abhaken.
Wenn alles erledigt ist, diese Datei und den Verweis in `CLAUDE.md` loeschen.

## 1. Stand holen und Abhaengigkeiten installieren

Seit dem Gruppen-Sync (PR #22–#27) gibt es neue native Pakete: `expo-camera`, `react-native-svg`,
`react-native-qrcode-svg`. Ausserdem hat sich `app.json` geaendert (expo-camera-Plugin mit Kamera-Text,
`recordAudioAndroid: false`, `microphonePermission: false`).

- [ ] `git checkout main && git pull`
- [ ] `npm ci` (nicht `npm install`, der Lockfile ist massgeblich)
- [ ] Native Ordner neu erzeugen, weil `app.json` neue Plugins hat: `npx expo prebuild -p ios --clean`
- [ ] `npm run ios` — Build muss durchlaufen
- [ ] `npm run typecheck`, `npm run lint`, `npm test` (erwartet: 768 Tests gruen, 40 uebersprungen)

## 2. Gruppen-Sync auf iOS ausprobieren (geht nur ausserhalb des Firmennetzes)

Das Firmennetz sperrt `mein-naechster-urlaub.de`; zu Hause am Mac geht es (ohne Firmen-VPN).

- [ ] Im iOS-Simulator: Gruppe anlegen, in der Gruppenverwaltung "Gruppe teilen" -> Anzeigename, QR-Code
      und Link erscheinen
- [ ] Zweites Geraet: Web-App `https://thomasthiessenhusen.github.io/doppelkopf-schreiber/` im Mac-Browser,
      Einladungslink oeffnen -> "Im Browser oeffnen" -> beitreten
- [ ] Beide tragen Spiele in denselben Bogen ein; gleichzeitig "Spiel 7" -> Konfliktdialog
- [ ] Ein Geraet offline (Flugmodus/Netz aus), Spiele eintragen, wieder online -> Abgleich
- [ ] "Gruppe beitreten" -> "QR-Code scannen": Kamera-Abfrage erscheint mit dem Text aus `app.json`
      (im Simulator gibt es keine Kamera — echtes iPhone per Kabel, falls moeglich)
- [ ] Optional Vertragstests gegen den Server direkt vom Mac:
      `SYNC_BASE_URL=https://mein-naechster-urlaub.de npx jest syncServer`

## 3. Bekannte Kleinigkeiten (nicht dringend)

Liste der zurueckgestellten Punkte: [docs/sync-server.md](sync-server.md) (Abschnitt "Naechste Schritte")
und der Abschlussbericht im PR #27. Beim Testen besonders darauf achten:

- Konfliktdialog nennt nie den Namen des anderen Geraets ("von Anna")
- Bricht man das Verschieben eines Bogens in eine neue Gruppe ab, bleibt eine leere Gruppe uebrig
- Platzhalter-Spieler heissen fest "Unbekannt (…)" (nicht uebersetzt)
