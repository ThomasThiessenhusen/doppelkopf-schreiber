# Serien: Statistik ueber mehrere Saisons — Design

Stand: 2026-12-22 · Status: von Thomas freigegeben (2026-12-22), umgesetzt auf Branch `feat/serien` · Groesse: mittel

## Absicht und Warum

Thomas will Statistiken ueber mehrere Saisons fuehren. Heute ist jede `SheetGroup`
(Saison oder Turnier) eine Insel: Die Rangliste (`GroupRankingsScreen`,
`calculateGroupRankings`) rechnet immer genau eine Gruppe. Die Saisongruppen sollen
sich kennen, also unter einer gemeinsamen Klammer zusammengefasst werden.

## Entscheidungen von Thomas (2026-12-22)

- **Modell: eigene Klammer, genannt „Serie".** Ein benanntes Objekt, dem Gruppen
  zugeordnet werden, analog zu Bogen → Gruppe. Verworfen: Vorgaenger-Verkettung,
  Ad-hoc-Auswahl in der Statistik.
- **Sync: die Zuordnung wird mitsynchronisiert.** Andere Mitglieder einer geteilten
  Gruppe sehen die Serie automatisch.
- **Inhalt: Aufschluesselung je Saison.** Tabelle mit einer Zeile je Spieler und
  einer Spalte je Saison, dazu die Summe.
- **Turniere** koennen ebenfalls einer Serie zugeordnet werden.

## Ziele

- Gruppen lassen sich einer Serie zuordnen und wieder herausnehmen.
- Eine Serie hat einen Namen, der sich aendern laesst.
- Statistik einer Serie: Spieler × Saisons mit Summenspalte, umschaltbar zwischen
  Platzierungspunkten, Spielpunkten und gewonnenen Soli.
- Die Zuordnung reist ueber den Gruppen-Sync zu allen Mitgliedern.
- Die bisherige Rangliste je Gruppe bleibt unveraendert.

## Nicht-Ziele

- Keine Aenderung an Server, Datenbankschema oder Sync-Protokoll.
- Keine eigene Serie-Einheit auf dem Server, kein eigener Schluessel fuer eine Serie.
- Keine Saisonsieger-Liste und keine Summen-Ranglisten (nicht gewaehlt; spaeter moeglich).
- Serien werden nicht verschachtelt.

## Ausgangslage im Code (geprueft)

- `SheetGroup` hat `id`, `name`, `type`, `createdAt`, `updatedAt`, `dirty`
  (`src/domain/models/sheetGroup.ts`).
- Der Gruppen-Payload im Sync ist `{ name, type }` (`groupToPayload`,
  `applyGroupPayload` in `src/application/sync/payloads.ts`).
- Der Server prueft nur, dass `payload` ein JSON-Objekt unter einer Groessengrenze
  ist; den Inhalt speichert er unveraendert (`server/src/Changes.php`).
- `wrapSheetGroupRepository` erzeugt beim Speichern einer geteilten Gruppe
  automatisch einen Sync-Eintrag, sobald sich der Payload aendert.
- `calculateGroupRankings` rechnet aus einer Liste von Boegen; Spieler-IDs sind lokale
  Pool-IDs (beim Beitritt werden Gruppen-Spieler auf lokale Spieler abgebildet). Ueber
  mehrere Gruppen zu aggregieren ist also auf dem Geraet moeglich.

## Design (Entscheidungen von Claude — zum Pruefen)

1. **Serie als Feld an der Gruppe, nicht als eigenes Objekt.**
   `SheetGroup.series: { id: string; name: string } | null`. Eine Serie existiert,
   solange mindestens eine Gruppe sie traegt. Damit gibt es nichts, was getrennt
   synchronisiert, geloescht oder verwaist werden kann.
2. **Sync ueber den Gruppen-Payload.** `groupToPayload` liefert
   `{ name, type, series }`. Server und Protokoll bleiben, wie sie sind.
3. **Rueckwaertskompatibel mit aelteren App-Versionen.** Fehlt `series` im
   empfangenen Payload (Geraet mit alter App), bleibt die lokale Zuordnung erhalten.
   Ausdruecklich entfernt wird sie nur durch `series: null`. Grund: Eine alte App
   sendet beim Umbenennen `{ name, type }` und wuerde die Serie sonst bei allen loeschen.
   Lokale Speicherung: `series` fehlt in alten JSON-Dateien → `null`.
4. **Serienname.** Er steht redundant in jeder Gruppe. Umbenennen schreibt alle lokalen
   Gruppen der Serie (geteilte erzeugen je einen Sync-Eintrag). Weichen die Namen ab
   (z. B. ein Mitglied kennt nur eine Saison), zeigt die App den Namen der zuletzt
   geaenderten Gruppe (`updatedAt`).
5. **Teilmengen sind normal.** Wer nur Saison 2026 geteilt bekommen hat, sieht die Serie
   mit genau dieser Saison. Die Statistik zeigt immer die Gruppen, die auf diesem
   Geraet zur Serie gehoeren.
6. **Saisons und Turniere.** Beide Gruppentypen lassen sich zuordnen (Entscheidung
   Thomas); sie sind funktional identisch.
7. **Reihenfolge der Spalten:** nach dem fruehesten Bogen-Datum der Gruppe, ersatzweise
   `createdAt` der Gruppe. Aelteste links.
8. **Statistik-Berechnung.** Neue reine Funktion `calculateSeriesBreakdown` in
   `src/domain/scoring/`, die je Gruppe `calculateGroupRankings` aufruft und daraus
   Zeilen (Spieler), Spalten (Gruppen), Zellen und Summe baut. Spieler ohne Teilnahme
   in einer Saison: Zelle leer („–"), zaehlt als 0 in der Summe. Sortierung nach Summe,
   Gleichstand nach Namen. Der Schalter „Vertretungen einrechnen" wirkt wie in der
   Gruppen-Rangliste.
9. **Oberflaeche.**
   - Gruppenverwaltung: Gruppen derselben Serie stehen unter einer Ueberschrift mit
     dem Seriennamen; Gruppen ohne Serie darunter wie bisher.
   - Menue einer Gruppe: „Zu Serie hinzufuegen …" bzw. „Andere Serie …" (Dialog:
     vorhandene Serie waehlen oder neue mit Namen anlegen) und „Aus Serie entfernen".
   - Menue der Serien-Ueberschrift (Tippen oeffnet die Statistik): „Statistik",
     „Serie umbenennen", „Serie aufloesen"
     (entfernt die Zuordnung bei allen Gruppen; Boegen und Gruppen bleiben).
   - Neuer Screen `SeriesStats` (Route in `RootStackParamList`, Parameter `seriesId`):
     Umschalter Platzierungspunkte / Punkte / Soli, Tabelle mit fester Namensspalte
     und horizontal scrollbaren Saisonspalten, Summenspalte rechts (fest).
   - Neue Gruppe anlegen in der Gruppenverwaltung: optional direkt einer Serie
     zuordnen, vorbelegt mit der Serie der zuletzt angelegten Gruppe. (Die Schnell-Anlage
     einer Gruppe in NewSheet/Sheet bleibt ohne Serie; zuordnen geht danach im Gruppenmenue.)
   - Rangliste einer Gruppe: Knopf „Statistik der Serie …", wenn die Gruppe zu einer
     Serie gehoert.
10. **Export/Import (Datei).** `series` wird im Gruppen-JSON mitgeschrieben; der Import
    uebernimmt es. Alte Dateien ohne Feld → keine Serie.
11. **Texte** de und en.

## Tests

- `sheetGroup` JSON-Roundtrip mit und ohne `series`.
- `payloads`: `series` vorhanden / `null` / fehlend (alte App) → erhalten.
- `calculateSeriesBreakdown`: mehrere Saisons, Spieler fehlt in einer Saison,
  Vertretungen, leere Saison, Spaltenreihenfolge.
- Sync: Zuordnen einer geteilten Gruppe erzeugt einen group-Eintrag in der Outbox.

## Offene Risiken

- Spieler-Identitaet ueber Saisons haengt an der Zuordnung beim Beitritt: Wurde „Anna"
  in Saison 2026 einem anderen lokalen Spieler zugeordnet als in 2025, erscheint sie
  zweimal. Abhilfe ausserhalb dieses Features (Spieler zusammenfuehren).
- Gleichzeitiges Umbenennen der Serie auf zwei Geraeten: Es gewinnt je Gruppe der
  spaetere Schreiber; Namen koennen kurz abweichen (Punkt 4 faengt das ab).
