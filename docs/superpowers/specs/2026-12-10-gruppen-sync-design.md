# Geteilte Gruppen mit Sync ueber mein-naechster-urlaub.de — Design

Stand: 2026-12-10 · Status: von Thomas freigegeben (2026-12-10) · Groesse: Projekt

## Absicht und Warum

Mehrere Handys sollen dieselbe Saison (`SheetGroup`) samt ihren Spielboegen
gemeinsam fuehren. Heute werden Daten nur per Datei (Export/Import-Huelle,
`formatVersion` 1/2) weitergegeben. Thomas besitzt die Domain
`mein-naechster-urlaub.de` (Strato, Paket "Hosting Starter"); sie ist noch
ungenutzt und darf fuer Tests dienen.

Gewuenscht (Thomas): "A shared group that stays in sync". Am Spieltisch koennen
mehrere Personen gleichzeitig Spiele in denselben Bogen eintragen.

## Ziele

- Eine Gruppe wird per Einladungslink / QR-Code geteilt; wer den Schluessel hat,
  sieht und aendert die Gruppe.
- Mehrere Handys tragen gleichzeitig Spiele ein, ohne dass Spiele verloren gehen.
- Der Live-Stand (Punkte, Bockrunden) aktualisiert sich auf allen Handys per Polling.
- Die App bleibt local-first: Eintragen funktioniert offline, Sync holt nach.

## Nicht-Ziele

- Keine Benutzerkonten, kein Login, keine E-Mail.
- Kein Echtzeit-Push (WebSockets sind auf Shared Hosting nicht verfuegbar).
- Kein Sync der App-Einstellungen (`AppSettings`) — bleiben pro Geraet.
- Kein oeffentliches Verzeichnis von Gruppen; nur wer den Schluessel kennt, kommt ran.

## Anti-Ziele (waere ein Misserfolg, auch wenn es technisch laeuft)

- Ein eingetragenes Spiel geht still verloren oder wird doppelt gezaehlt.
- Offline-Nutzung wird durch Sync schlechter als heute.
- Ein toter Client blockiert die anderen (daher keine harten Sperren).

## Randbedingungen

- Hosting: Strato Hosting Starter = klassisches Shared Hosting. Erwartet (**vor
  Baubeginn im Strato-Kundenbereich pruefen**): PHP, MySQL, SFTP, HTTPS; kein Node,
  keine Dauerprozesse.
- App: Expo SDK 55, React Native, TypeScript strict, Zustand, `expo-file-system/legacy`.
  Es gibt Web-Varianten (`*.web.ts`); der Web-Build braucht CORS-Header am API.
  Android/iOS brauchen kein CORS.
- Beide Build-Umgebungen (Windows/Android, macOS/iOS) muessen baubar bleiben;
  neue Dependencies nur mit `package-lock.json` (siehe CLAUDE.md).
- Datenschutz: Spielernamen sind personenbezogen. Gruppen nur ueber den
  unratbaren Schluessel erreichbar, mit Loeschfunktion fuer die ganze Gruppe.
- Zugangsdaten (DB, Server) gehoeren nie ins Repo.

## Ausgangslage im Code (geprueft)

- `Game`, `GameSheet`, `Player`, `SheetGroup` haben stabile `id`s;
  `GameSheet.groupId` verbindet Bogen und Gruppe.
- `SheetGroup` und `GameSheet` tragen schon ein `dirty`-Flag, ausdruecklich als
  "Sync-Marker fuer eine spaetere Cloud-Anbindung" (`sheetGroup.ts`).
- Die Spielnummer ist **implizit**: Runden und Position ergeben sich aus dem Array;
  `removeGame` nummeriert die Runden neu (`gameSheet.ts`). Punkte werden aus den
  Rohdaten berechnet (`scoreCalculator`), nicht gespeichert. Die Bockrunden-Logik
  haengt von der Spielreihenfolge ab (`bockResolver`).
- Import-Pipeline mit Diff, Review-Screen und Apply existiert
  (`src/application/import/`) und kann fuer den Erst-Beitritt wiederverwendet werden.

## Ansaetze (Entscheidung Thomas: Ansatz B)

- **A. Link-Upload eines Schnappschusses** (PHP + Dateien). Einfach, aber kein
  Sync. Verworfen: Thomas will Sync.
- **B. Eigene PHP-API mit MySQL, Aenderungsprotokoll, Polling.** Gewaehlt.
  Passt zur eigenen Domain; mehr Aufwand, dafuer volle Kontrolle und keine
  Drittanbieter-Daten.
- **C. Externer Dienst (Supabase/Firebase).** Verworfen: Domain wuerde nur Alias,
  Spielerdaten bei Dritten.

### Konfliktstrategie (Entscheidung Thomas: Option 2)

Beim Hinzufuegen eines Spiels sendet das Handy die **Spielnummer, die es erwartet**
(Anzahl Spiele, die es im Bogen kennt, + 1). Hat der Server dafuer schon ein Spiel,
lehnt er ab, und die App fragt: "Spiel 7 wurde gerade von Anna eingetragen. Als
Spiel 8 trotzdem hinzufuegen?" So wird das typische Doppeleintragen am Tisch
vor dem Entstehen abgefangen. Verworfen: Doppel-Warnung hinterher.

## Design (Entscheidungen von Claude — zum Pruefen)

1. **Sync-Einheit** ist die Gruppe: `SheetGroup` + alle Boegen mit dieser `groupId`
   und die dort referenzierten Spieler (Namen). Einzelne Boegen ohne Gruppe bleiben lokal.
2. **Zugang ueber Gruppenschluessel** (zufaellig, >= 128 Bit) im Einladungslink
   `https://mein-naechster-urlaub.de/g/<schluessel>` plus QR-Code. Schluessel gibt
   Lese- und Schreibrecht. Gruppe kann serverseitig komplett geloescht werden; der
   Schluessel kann erneuert werden (alter wird ungueltig).
3. **Server speichert Aenderungen, keine Ganzdateien.** Jede Aenderung
   (Spiel hinzu/geaendert/geloescht, Bogen-Metadaten, Spielername) ist ein Eintrag mit
   fortlaufender Server-Nummer. Clients holen "alles nach Nummer n" (Polling, z. B.
   alle 3–5 s bei offenem Bogen, selten sonst).
4. **Loeschen als Markierung** (Tombstone), damit Loeschungen alle Handys erreichen.
5. **Reihenfolge bestimmt der Server** (Aufnahmereihenfolge pro Bogen). Daraus
   rechnen alle Clients Runden, Spielnummern und Bock identisch aus.
6. **Bearbeiten bestehender Spiele:** weiche Sperre (Lease, ca. 2 Min., laeuft von
   selbst ab) mit Hinweis "Anzeigename bearbeitet gerade"; zusaetzlich
   Versionsnummer pro Spiel, die einen zweiten, verspaeteten Schreibzugriff abweist
   ("Spiel wurde zwischenzeitlich geaendert"). Keine harte Sperre — tote Handys.
   (Thomas wollte eine "Sperre pro Spiel"; diese leichte Form ist mein Vorschlag.)
7. **Anzeigename pro Geraet** (neues Feld, nur lokal + im Lease), fuer
   "Anna hat Spiel 7 eingetragen".
8. **Offline:** Aenderungen werden lokal vorgemerkt (vorhandenes `dirty`-Konzept
   erweitern) und beim naechsten Kontakt gesendet; die Spielnummer-Abfrage
   (Punkt Konfliktstrategie) greift dann ebenfalls.
9. **Erst-Beitritt** ueber den Link: Server liefert den kompletten Stand; die
   bestehende Import-Review kann den Abgleich mit lokalen Spielern uebernehmen
   (gleicher Name, andere ID -> Zuordnung noetig; Details Aufgabe der Planung).

## Praezisierungen aus der Builder-Pruefung (Entscheidungen von Claude)

- **Spielnummer** = Position unter den nicht geloeschten Spielen in Server-Reihenfolge.
  Die Erwartungs-Pruefung beim Hinzufuegen vergleicht gegen die Anzahl nicht geloeschter
  Spiele. Geloeschte Spiele (Tombstones) belegen keine Nummer; Nummern ruecken nach.
- **Idempotenz:** Die Spiel-`id` wird auf dem Client erzeugt und ist der Idempotenz-
  Schluessel; ein wiederholter Request nach Netzabbruch zaehlt nie doppelt.
- **Offline-Eintraege mit belegter Nummer** werden beim naechsten Sync nicht automatisch
  entschieden: Sie bleiben im Zustand "wartet auf Entscheidung", die App fragt den Nutzer
  (Anti-Ziel: nichts still verlieren oder doppelt zaehlen).
- **Spieler-Zuordnung beim Beitritt:** nach Name abgleichen, bei Konflikt nachfragen,
  nie automatisch zusammenfuehren. Umbenennungen werden als Aenderung synchronisiert.
- **Gruppe teilen** ist eine explizite Aktion an einer bestehenden `SheetGroup`
  ("Gruppe teilen"): der lokale Stand wird als Anfangszustand hochgeladen. Tritt ein
  Geraet bei, bleiben seine uebrigen lokalen Gruppen und Boegen unveraendert.
- **Admin-Token:** Beim Anlegen entsteht zusaetzlich ein Admin-Token, nur auf dem
  Ersteller-Geraet. Nur damit lassen sich Gruppe loeschen und Schluessel erneuern;
  der normale Schluessel gibt nur Lesen und Schreiben.
- **Gruppe geloescht oder Schluessel erneuert (HTTP 410/401):** Das Geraet behaelt die
  lokale Kopie, markiert sie "nicht mehr geteilt" und zeigt einen Hinweis.
- **Hosting-Pruefung zuerst:** Schritt 1 des Plans ist ein Spike mit Go/No-Go (PHP-Version,
  MySQL, atomarer Zaehler, SFTP). Ohne MySQL faellt Ansatz B; Flat-Files mit Locking
  sind kein vorgesehener Ausweichplan.
- **Groessenordnung** fuer Tests und Limits: bis ca. 100 Spiele pro Bogen, 50 Boegen
  pro Gruppe, 10 Geraete. Polling mit adaptivem Backoff; ein Lasttest ist ein Tor
  vor der Freigabe.
- **Web-Build (GitHub Pages):** nimmt ab Version 1 am Sync teil (Entscheidung 2026-12-15, siehe unten).

## Entscheidungen von Thomas (2026-12-10)

- **Einladungslink:** Version 1 nutzt eine Landingpage auf der Domain mit QR-Code und
  "Link in der App einfuegen". Kein Universal/App-Link, keine native Zusatzkonfiguration.
- **Weiche Sperre (Lease) kommt in Version 2.** Version 1 hat nur die Versionsnummer pro
  Spiel (zweiter, veralteter Schreibzugriff wird abgewiesen) plus die
  Spielnummer-Pruefung beim Hinzufuegen. Punkt 6 im Design oben gilt ab Version 2.
- **Hosting laut Thomas:** Strato Hosting Starter bietet PHP 8.2 / 8.3 / 8.4 / 8.5 und
  MariaDB 11.8. Claude waehlt PHP 8.4 (ausgereift, lange unterstuetzt) und MariaDB als
  Datenbank; der Hosting-Spike prueft weiterhin Zaehler, SFTP und Limits.

## Entscheidungen von Thomas (2026-12-15)

- **Web-App auf GitHub Pages synct mit.** Der Server sendet CORS-Header fuer eine Liste erlaubter
  Herkuenfte (Standard: `https://thomasthiessenhusen.github.io` und `http://localhost:8081` fuer die
  Entwicklung; anpassbar in `config.php`) und beantwortet Preflight-Anfragen (`OPTIONS`).
- **Landingpage mit Knopf "Im Browser oeffnen":** fuehrt zur Web-App mit dem Schluessel im Fragment,
  `https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=<schluessel>`. Das Fragment
  erreicht die Server von GitHub nicht. Die Web-App wertet `#join=` im Folgeplan (App-Client) aus.
- **Hosting:** Domain-Ziel bei Strato ist der Ordner `/spike` (Webroot); `config.php` und `src/` liegen
  im Hauptverzeichnis daneben. Im Firmennetz ist die Domain gesperrt.

## Dem Builder ueberlassen

API-Form (Endpunkte, JSON), MySQL-Schema, genaue Polling-Intervalle, Lease-Dauer,
Aufbau der neuen Zustand-/Repository-Schicht, Texte (de/en), Tests, Deployment per SFTP,
Rate-Limit und Groessenlimits, Umgang mit Uhrzeit-Unterschieden der Handys
(Reihenfolge nie nach Client-Uhr).

## Offene Risiken

- Schluessel im Link ist wie ein Passwort; wer ihn weitergibt, gibt Schreibrechte weiter.
- Shared-Hosting-Limits (Anfragen pro Minute, DB-Verbindungen) bei Polling noch unbekannt.
- Spieler-Zuordnung beim Beitritt (gleicher Name, verschiedene Geraete) ist fachlich offen.
