# Geteilte Gruppen: App-Client — Design

Stand: 2026-12-16 · Status: Entwurf, zur Freigabe durch Thomas (Builder-Pruefung eingearbeitet) · Groesse: Projekt

Baut auf: [Gruppen-Sync-Design](2026-12-10-gruppen-sync-design.md) (freigegeben) und dem fertigen Server
([docs/sync-server.md](../../sync-server.md), Vertrag in
[src/data/sync/syncApiTypes.ts](../../../src/data/sync/syncApiTypes.ts)). Was dort entschieden ist, gilt weiter
und wird hier nicht wiederholt (Konfliktstrategie Spielnummer, Admin-Token, Tombstones, Server-Reihenfolge,
Web-App mit CORS, Lease erst in Version 2).

## Absicht und Warum

Mehrere Handys fuehren eine Saison (`SheetGroup`) mit ihren Boegen gemeinsam, am Spieltisch auch gleichzeitig.
Der Server laeuft; jetzt braucht die App die Gegenseite: teilen, beitreten, abgleichen, Konflikte entscheiden.
Die App bleibt local-first: Eintragen funktioniert wie heute, auch offline.

## Ziele

- "Gruppe teilen" an einer bestehenden Gruppe: Einladungslink und QR-Code.
- "Gruppe beitreten" per Link (einfuegen), QR-Code (scannen) oder in der Web-App per `#join=<schluessel>`.
- Spiele, Boegen, Gruppenname und Spieler gleichen sich zwischen allen Geraeten ab (Polling).
- Konflikte (Spielnummer belegt, Spiel zwischenzeitlich geaendert) entscheidet der Mensch per Dialog.
- Spieler werden zwischen Gruppe und eigener Spielerliste **nur auf Bestaetigung** verknuepft.
- In der Spielerliste sieht man je Spieler, in welchen Gruppen er vorkommt.

## Nicht-Ziele

- Weiche Sperre beim Bearbeiten (Lease): Version 2.
- Push-Benachrichtigungen, Abgleich im Hintergrund bei geschlossener App.
- Abgleich von Boegen ohne Gruppe und von App-Einstellungen.
- Konten, Login, Geraeteverwaltung.

## Anti-Ziele (Misserfolg, auch wenn es technisch laeuft)

- Ein Spiel geht still verloren oder wird doppelt gezaehlt.
- Offline-Nutzung wird schlechter als heute.
- **Spieler werden ungefragt zusammengefuehrt** (Thomas, 2026-12-16).
- Eine Gruppe "haengt", weil ein Handy tot ist oder ein Konflikt unbeantwortet bleibt; andere Boegen und Gruppen
  bleiben davon unberuehrt.

## Randbedingungen

- Expo SDK 55, React Native, TypeScript strict, Zustand, Repositories ueber `createStorage` (nativ Dateien,
  Web IndexedDB/localStorage). Beide Builds (Android/Windows, iOS/macOS) muessen baubar bleiben; neue
  Abhaengigkeiten nur mit `package-lock.json`, native Rechte (Kamera) ueber `app.json`.
- `expo-crypto`, `expo-linking`, `expo-sharing` sind vorhanden. QR-Code anzeigen und scannen braucht neue
  Pakete (Wahl dem Builder ueberlassen, siehe unten).
- Server-Vertrag ist fest (siehe `syncApiTypes.ts`): Schluessel und Admin-Token erzeugt der Client; hoechstens
  20 Aenderungen je Push, Payload je Aenderung hoechstens 16 KB, `initial` beim Anlegen hoechstens 256 KB,
  Pull in Seiten (`hasMore`), 429 mit `Retry-After`, 404 = Schluessel erneuert/unbekannt, 410 = geloescht.
- Im Firmennetz ist die Domain gesperrt: die App muss "Server nicht erreichbar" wie offline behandeln.
- Lasttest: Abfrage alle 3 s ist tragbar (501 Anfragen, 0 Fehler, p95 149 ms).

## Ausgangslage im Code (geprueft)

- Spieler liegen in einem app-weiten Pool (`Player`: `id`, `playerName`, `firstName`, `lastName`). Boegen
  verweisen ueber `playerIds`, Spiele ueber `rePlayerIds`, `contraPlayerIds`, `sittingOutPlayerId`,
  `pointsByPlayerId`, Vertretungen ueber `substitutions`.
- Spiele stecken in Runden (`GameSheet.rounds[].games[]`). Runden sind reine Abschnitte: je 4 Spiele (5 bei
  5 Spielern) in Eingabereihenfolge (`currentOrNextRound`, `gamesPerRound`). Sie lassen sich also aus der
  Server-Reihenfolge der Spiele eindeutig neu bilden.
- Die Import-Pruefung (`src/application/import/importDiff.ts`, `ImportReviewScreen`) kennt bereits
  Spieler-Entscheidungen ("lokalen nehmen", "zusammenfuehren", "als neu"); ihre Bausteine koennen fuer den
  Beitritt genutzt werden.
- `SheetGroup.dirty` und `GameSheet.dirty` existieren als Sync-Marker.

## Ansaetze (Entscheidung Thomas, 2026-12-16: A)

- **A. Verknuepfung je Gruppe (gewaehlt).** Die eigene Spielerliste bleibt die Liste der Personen auf diesem
  Geraet. Jede geteilte Gruppe hat eigene Spieler-IDs. Das Geraet merkt sich je Gruppe
  "Gruppen-Spieler X = mein Spieler Y". Boegen, Ranglisten und Statistik arbeiten weiter mit lokalen IDs; nur der
  Abgleich uebersetzt. Dieselbe Person kann so mit mehreren Gruppen verknuepft sein. Preis: Uebersetzung bei
  jedem Senden und Empfangen.
- **B. Gruppen-Spieler als eigene Eintraege plus Klammer "Person".** Einfacherer Abgleich, aber Spielerliste,
  Ranglisten und Spielerzaehlung muessten auf "Person" umgebaut werden. Verworfen: zu viel bestehender Code.
- **C. Lokale ID durch Gruppen-ID ersetzen (Umschluesseln).** Verworfen: eine Person koennte nur mit einer
  einzigen Gruppe verknuepft sein; Thomas hat Personen in mehreren Spielgemeinschaften.

## Entscheidungen von Thomas (2026-12-16)

- **Spielernamen sind innerhalb einer geteilten Gruppe eindeutig.** Zur Not muss vor dem Beitritt ein Name
  geaendert werden.
- **Nie ungefragt zusammenfuehren.** Gleicher Name ist nur ein Vorschlag; der Mensch bestaetigt.
- **Je Spieler sichtbar, in welchen Gruppen er ist.**
- **Dieselbe echte Person kann in mehreren Gruppen mit verschiedenen IDs vorkommen** und wird lokal mit jeder
  davon verknuepft (Ansatz A).
- **Namen je Gruppe (1a):** Jede Gruppe behaelt ihren eigenen Spielernamen. Auf dem Geraet zeigt die App ueberall
  den lokalen Namen. Umbenennen in der Gruppe aendert nur den Gruppennamen (lokal ein Hinweis); lokales
  Umbenennen fragt je verknuepfter Gruppe, ob der Name dort auch geaendert werden soll.
- **Boegen und Gruppe (2):** Bogen in eine geteilte Gruppe verschieben = mit allen Spielen hochladen. Bogen aus
  der Gruppe nehmen oder loeschen = fuer alle aus der Gruppe entfernen, nach Rueckfrage "Der Bogen wird bei allen
  Mitspielern entfernt"; beim Herausnehmen bleibt die lokale Kopie. Geteilte Gruppe lokal loeschen = nur auf
  diesem Geraet abkoppeln und loeschen; fuer alle loeschen nur ueber die eigene Admin-Funktion.

## Design (Entscheidungen von Claude — zum Pruefen)

### 1. Was geteilt wird und wie es auf dem Server aussieht

- Einheit ist die Gruppe: `SheetGroup` + alle Boegen mit dieser `groupId` + die Spieler, auf die diese Boegen
  verweisen. Andere Gruppen und Boegen ohne Gruppe bleiben lokal.
- **IDs:** Gruppe, Boegen und Spiele behalten ihre (zufaelligen) IDs; das beitretende Geraet legt sie mit
  denselben IDs an. **Nur Spieler** werden uebersetzt (Ansatz A).
- **Payloads** (JSON-Objekte, Spieler-IDs darin sind Gruppen-Spieler-IDs):
  - `group`: Name, Typ.
  - `player`: nur `playerName`. Vor- und Nachname bleiben auf dem Geraet (Datensparsamkeit).
  - `sheet`: Titel, `createdAt`, `playedAt`, `playerIds`, Bock-Modus- und Sonderpunkt-Override, Vertretungen.
  - `game`: alle Felder von `Game`; Bogen ueber `sheetId`. Die Reihenfolge bestimmt der Server; Runden bildet
    jedes Geraet daraus neu (Abschnitte zu 4 bzw. 5 Spielen).
- **Gruppen-Spieler-IDs:** Beim Teilen bekommt jeder verwendete lokale Spieler eine neue, zufaellige
  Gruppen-Spieler-ID (nicht seine lokale ID), damit keine lokale ID das Geraet verlaesst und ein Spieler in
  mehreren Gruppen unterschiedliche IDs hat.

### 2. Lokale Sync-Daten (neu, persistiert, je geteilter Gruppe)

- Verbindung: Gruppenschluessel, Admin-Token (nur auf dem Ersteller-Geraet), zuletzt gelesene `seq`, Status
  (`geteilt` / `nicht mehr geteilt`), bekannte Server-Versionen je Entitaet (fuer `baseVersion`).
- **Spieler-Verknuepfungen:** Gruppen-Spieler-ID ↔ lokale Spieler-ID, dazu der aktuelle Name in der Gruppe
  (Namen je Gruppe, Entscheidung 1a). Je Gruppe zeigt jeder Gruppen-Spieler auf genau einen lokalen Spieler; ein
  lokaler Spieler kann in mehreren Gruppen verknuepft sein. Die Eindeutigkeit gilt fuer die Gruppennamen.
- **Ausgang (Warteschlange):** noch nicht bestaetigte Aenderungen in Eingabereihenfolge, ueberlebt App-Neustart.
  Eintraege im Zustand "wartet auf Entscheidung" (siehe 5).
- **Anzeigename** des Geraets ("Anna hat Spiel 7 eingetragen"): neues Feld in den App-Einstellungen, beim ersten
  Teilen oder Beitreten einmal abgefragt, spaeter aenderbar. Wird als `deviceName` gesendet.

### 3. Abgleich

- Jede lokale Aenderung an einer geteilten Gruppe (Spiel hinzu/aendern/loeschen, Bogen anlegen/aendern/loeschen,
  Gruppenname, Spielername) erzeugt einen Eintrag im Ausgang und wird sofort lokal angezeigt.
- Senden in Paketen zu hoechstens 20, in Reihenfolge; jede Aenderung mit eigener `clientChangeId`, Wiederholung
  nach Netzfehler mit derselben Id.
- Lesen: `after=<seq>`, Seiten bis `hasMore = false`; empfangene Aenderungen werden in die lokalen Repositories
  uebernommen (Spieler-IDs uebersetzt). Eigene, schon angewendete Aenderungen werden erkannt und nicht doppelt
  angewendet.
- **Takt:** alle 3 s, solange ein Bogen dieser Gruppe offen und die App im Vordergrund ist; sonst im Vordergrund
  alle 60 s; im Hintergrund nicht. Bei Fehlern Backoff bis 60 s, `Retry-After` beachten. Nicht erreichbar =
  offline: lokal weiter eintragen, Hinweis "nicht synchron" mit Zeitpunkt des letzten Abgleichs.

### 4. Spieler

- **Beim Beitritt** zeigt eine Pruefseite jeden Gruppen-Spieler mit Vorschlag:
  - lokaler Spieler mit gleichem Namen vorhanden -> Vorschlag "verknuepfen mit <Name>", Alternative
    "als neuen Spieler anlegen";
  - sonst "als neuen Spieler anlegen".
  - Nichts wird ohne Bestaetigung verknuepft (ein Knopf "Alle Vorschlaege uebernehmen" ist erlaubt, weil er
    sichtbar bestaetigt).
- **Neu auftauchende Gruppen-Spieler** im laufenden Betrieb: gibt es lokal keinen gleichnamigen Spieler, wird er
  als neuer lokaler Spieler angelegt und verknuepft (das ist kein Zusammenfuehren). Gibt es einen, fragt die App
  (verknuepfen / neu anlegen). Bis zur Antwort werden die Aenderungen dieser Gruppe angehalten (nicht verworfen),
  andere Gruppen laufen weiter.
- **Namen eindeutig in der Gruppe:** Ein neuer Gruppenname fuer einen Spieler (beim Teilen, beim Hinzufuegen zu
  einem geteilten Bogen oder beim Umbenennen in der Gruppe) wird abgelehnt, wenn der Name dort schon vergeben ist (Vergleich ohne Gross-/Kleinschreibung und
  Rand-Leerzeichen). Beim Teilen werden doppelte Namen in der Gruppe vorab angezeigt und muessen aufgeloest
  werden.
- **Gleicher Name doppelt in der Gruppe** (z. B. offline auf zwei Geraeten angelegt): Dialog "Dieselbe Person?".
  Ja -> Zusammenfuehren **in der Gruppe** (Spiele und Boegen auf eine Gruppen-ID umschreiben, die andere als
  geloescht markieren; normale Aenderungen, alle Geraete sehen es). Nein -> einer muss umbenannt werden.
  Ein Geraet, das die beiden Gruppen-IDs mit **verschiedenen** lokalen Spielern verknuepft hatte, fragt beim
  Empfang nach, welchem lokalen Spieler die zusammengefuehrten Spiele zugeordnet werden (nie still).
- **Spielerliste:** je Spieler die Gruppen, in denen er vorkommt (lokale und geteilte; geteilte erkennbar).
  In der Spielerverwaltung lassen sich Verknuepfungen nachtraeglich setzen und loesen; Loesen legt fuer den
  Gruppen-Spieler einen neuen lokalen Spieler an, damit nichts verwaist.

### 5. Konflikte

- **Spiel hinzufuegen:** erwartete Nummer = nicht geloeschte Spiele im Bogen, wie das Geraet sie kennt, + 1.
  `number_taken` -> das Spiel bleibt lokal sichtbar, markiert "wartet auf Entscheidung"; Dialog
  "Spiel 7 wurde gerade von Anna eingetragen. Als Spiel 8 hinzufuegen?" -> Hinzufuegen (neue `clientChangeId`,
  aktuelle Nummer bzw. `forceAppend`) oder Verwerfen. Offline eingetragene Spiele werden genauso behandelt.
- **Spiel aendern oder loeschen:** mit `baseVersion`. `version_conflict` -> Dialog mit beiden Staenden
  ("zwischenzeitlich von Bernd geaendert"): Server-Stand uebernehmen oder eigenen Stand erneut senden.
- **Reihenfolge:** Wartet ein neues Spiel auf Entscheidung, warten spaeter eingetragene neue Spiele **desselben
  Bogens** dahinter (sie werden erst danach gesendet, ihre Nummer folgt). So aendert sich die Reihenfolge und
  damit Runden und Bock nie nachtraeglich. Andere Boegen und Aenderungen an bestehenden Spielen laufen weiter.
  Der Bogen zeigt die offenen Eintraege deutlich.
- **Boegen:** Aenderungen am Bogenkopf (Spieler, Vertretungen, Einstellungen, Titel, Datum) bekommen denselben
  Versionskonflikt-Dialog wie Spiele. **Gruppenname und Spielernamen in der Gruppe:** der zuletzt gesendete
  Stand gilt, mit Hinweis (geringe Tragweite, sichtbar).
- **5 Spieler:** Wird ein Spiel unter neuer Nummer hinzugefuegt, weist der Dialog darauf hin, wer laut neuer
  Position aussetzen wuerde, und bietet an, das Spiel vorher zu bearbeiten.

### 6. Teilen, Beitreten, Verlassen

- **Teilen** (an einer Gruppe, z. B. in der Gruppenverwaltung): Anzeigename sicherstellen, doppelte Namen
  aufloesen, Schluessel und Admin-Token mit `expo-crypto` erzeugen, Gruppe anlegen (`initial` bis 256 KB),
  Rest in Paketen nachschieben. Danach Einladungslink `https://mein-naechster-urlaub.de/g/<schluessel>`,
  QR-Code und "Link teilen" (System-Teilen).
- **Beitreten** (z. B. auf dem Startbildschirm): Link einfuegen oder QR-Code scannen; Web-App liest
  `#join=<schluessel>` und entfernt es danach aus der Adresszeile. Ablauf: Anzeigename, alles lesen,
  Spieler-Pruefseite (4), dann lokal anlegen. Uebrige lokale Daten bleiben unveraendert.
- **Ersteller-Geraet** (hat Admin-Token): "Schluessel erneuern" (neuer Link, alte Links ungueltig) und
  "Gruppe fuer alle loeschen" (mit Rueckfrage).
- **Jedes Geraet:** "Gruppe nicht mehr teilen" = nur lokal abkoppeln, lokale Kopie bleibt.
- **404 oder 410** vom Server: lokale Kopie bleibt, Gruppe wird "nicht mehr geteilt" markiert, Hinweis mit
  Moeglichkeit, per neuem Link wieder beizutreten.

### 7. Grenzen des Servers

- **Teilen** einer Gruppe, die ueber den Grenzen liegt (mehr als 50 Boegen, ein Bogen mit mehr als 100 Spielen,
  mehr als 6000 Eintraege), wird vorab abgelehnt, mit Angabe, was zu gross ist. Kein halbes Hochladen; bricht
  das Hochladen trotzdem ab, setzt es beim naechsten Versuch fort (gleiche Schluessel, gleiche `clientChangeId`s).
- **Im Spiel:** In einem geteilten Bogen mit 100 Spielen laesst die App kein weiteres Spiel zu und schlaegt einen
  neuen Bogen vor (der Server wuerde es ablehnen).

### 8. Backup und Import

- Das Backup enthaelt die Verbindungsdaten geteilter Gruppen (Schluessel, Admin-Token, Verknuepfungen), damit ein
  verlorenes Admin-Token wiederherstellbar ist; der Ausgang ist nicht enthalten.
- Beim Wiederherstellen oder Importieren werden Daten geteilter Gruppen **nicht** als Aenderungen gesendet. Die
  Gruppe wird stattdessen vom Server neu gelesen; der Server-Stand gilt. Ungesendete Aenderungen gehen dabei
  verloren; die App warnt vorher, wenn welche im Ausgang liegen.

### 9. Web-App

Gleicher Code; CORS ist am Server vorbereitet. Kamera-Scan im Browser ist optional; Link einfuegen und
`#join=` reichen.

## Dem Builder ueberlassen

Aufbau der Sync-Schicht (Dateien, Stores, Hooks), wie lokale Aenderungen abgefangen werden (Repository-Ebene
oder Store-Aktionen), Speicherformat der Sync-Daten und Migration, Wahl der QR-Pakete (Anzeige und Scan) im
Rahmen der Build-Regeln, genaue Texte (de/en) und Platzierung der Knoepfe, Tests (Einheitstests fuer
Uebersetzung, Runden-Neuaufbau und Warteschlange; Vertragstests existieren), Polling-Implementierung
(AppState, Fokus).

## Offene Risiken

- Zusammenfuehren in der Gruppe (doppelter Name) schreibt viele Spiele um; bei grossen Gruppen mehrere Pakete.
- Ein lange offline gewesenes Geraet kann viele "wartet auf Entscheidung"-Eintraege erzeugen.
