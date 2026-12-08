# Sonderpunkte konfigurierbar — Design (kurz)

Stand: 2026-12-08. Status: vom Nutzer freigegeben (im Gespraech).

## Ziel / Warum

Sonderpunkte, die am Tisch nicht gespielt werden, sollen in der Spielerfassung
komplett ausgeblendet werden koennen, um Platz zu sparen. Vorgabe als
App-Standard in den Einstellungen, pro Spielbogen ueberschreibbar (analog zum
Bockrunden-Modus: `defaultStackingMode` / `stackingModeOverride`).

Nicht-Ziele: Ansagen (Re/Kontra angesagt, Unter 90 ...) bleiben immer sichtbar;
gespeicherte Spiele und ihre Punkte aendern sich nie; keine getrennten Schalter
fuer Re und Kontra.

## Sorten (ein Schalter je Sorte, gilt fuer Re und Kontra)

Reihenfolge — verbindlich in Erfassung, Einstellungen und Bogen-Dialog:

1. In the dark — `reInTheDark`, `contraInTheDark`
2. Doppelkopf — `*Doppelkopf1..4` (ganze Stufenkette)
3. Fuchs gefangen — `*Fuchs1..2` (ganze Stufenkette)
4. Fuchs letzter Stich — `*FuchsLetzterStich`
5. Karlchen — `*Karlchen`
6. Karlchen gefangen — `*KarlchenGefangen`
7. Dulle gefangen — `*DulleGefangen` (Annahme: vom Nutzer nicht genannt, daher ans Ende)

## Regel

Eine Sorte ist in einem Bogen auswaehlbar, wenn sie im Bogen schon vorkommt
(irgendein Spiel in irgendeiner Runde traegt eines ihrer Flags) **oder** der
Bogen-Wert (`specialPointsOverride`, sonst App-Standard) sie erlaubt.
Folge: Eine im Bogen verwendete Sorte kann nachtraeglich nicht deaktiviert werden.
Punkte-Spiele tragen keine Flags und sperren nichts.

## Datenmodell

- `AppSettings.disabledSpecialPoints: readonly SpecialPointKind[]` (leer = alles an).
- `GameSheet.specialPointsOverride: readonly SpecialPointKind[] | null`
  (Liste der deaktivierten Sorten; `null` = App-Standard folgen).
- Speichern als "deaktiviert"-Liste: alte Dateien laden unveraendert, neue Sorten
  sind standardmaessig an. Feld im Bogen-JSON optional; `formatVersion` unveraendert.

## UI

- Einstellungen: Abschnitt "Sonderpunkte" mit 7 Schaltern.
- Neuer Bogen: Abschnitt mit 7 Schaltern, vorbelegt mit dem App-Standard
  (Ergebnis wird als Override gespeichert, wenn er vom Standard abweicht).
- Bogen-Menue: Dialog mit 7 Schaltern; verwendete Sorten an + gesperrt + Hinweis
  "Bereits im Bogen verwendet".
- Spielerfassung: nicht auswaehlbare Sorten gar nicht rendern. Beim Bearbeiten
  eines Spiels bleibt sichtbar, was es traegt (zaehlt als "verwendet").

## Tests

Regel (verwendet vs. erlaubt, Override vs. Standard), JSON-Roundtrip fuer
Settings und Bogen (inkl. altes Format ohne Feld), Filterung in der Erfassung.
