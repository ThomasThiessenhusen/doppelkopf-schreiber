# Gruppen-Sync: App-Client — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Die App teilt eine Gruppe ueber den fertigen Sync-Server, tritt per Link/QR/`#join=` bei, gleicht Boegen, Spiele, Gruppen- und Spielernamen per Polling ab und laesst den Menschen Konflikte und Spieler-Verknuepfungen entscheiden.

**Architecture:** Neue Sync-Schicht unter `src/application/sync/` (reine Logik: Payload-Abbildung, Aenderungserkennung, Ausgang, Eingang) und `src/data/sync/` (API-Client, Persistenz der Sync-Daten). Lokale Aenderungen werden an der Repository-Grenze erkannt: ein umhuellendes `GameSheetRepository`/`SheetGroupRepository` vergleicht alten und neuen Stand und legt Eintraege in den Ausgang; der Abgleich schreibt empfangene Aenderungen ueber die inneren Repositories (keine Echo-Schleife). Spieler-IDs werden je Gruppe uebersetzt (Ansatz A); Gruppe, Boegen und Spiele behalten ihre IDs. Ein Zustand-Store `syncStore` steuert Polling, Backoff und offene Entscheidungen; die UI liest nur ihn.

**Tech Stack:** Expo SDK 55, React Native, TypeScript strict, Zustand, Jest (`jest-expo`), `expo-crypto`; neu: QR-Anzeige und QR-Scan (Pakete in Task 13/14).

**Spec:** [docs/superpowers/specs/2026-12-16-gruppen-sync-client-design.md](../specs/2026-12-16-gruppen-sync-client-design.md) (freigegeben 2026-12-16), Server-Vertrag [src/data/sync/syncApiTypes.ts](../../../src/data/sync/syncApiTypes.ts), [docs/sync-server.md](../../sync-server.md).

## Global Constraints

- Server-Basis-URL: `https://mein-naechster-urlaub.de`; Einladungslink `https://mein-naechster-urlaub.de/g/<schluessel>`; Web-Beitritt `https://thomasthiessenhusen.github.io/doppelkopf-schreiber/#join=<schluessel>`.
- Schluessel und Admin-Token: je 16 Zufallsbytes aus `expo-crypto`, 32 Hex-Zeichen klein, verschieden.
- Server-Grenzen: 20 Aenderungen je Push, Payload je Aenderung <= 16384 Bytes JSON, `initial` <= 256 KB, 50 Boegen je Gruppe, 100 Spiele je Bogen, 6000 Eintraege je Gruppe, Pull-Seiten bis 500 (`hasMore`).
- HTTP 404 = Schluessel erneuert/unbekannt, 410 = Gruppe geloescht -> lokale Kopie bleibt, Status "nicht mehr geteilt". 429 -> `Retry-After` (Sekunden) abwarten. Netzfehler und "Server nicht erreichbar" = offline.
- Polling: 3 s bei offenem Bogen der Gruppe und App im Vordergrund, sonst 60 s im Vordergrund, im Hintergrund nie; Backoff bei Fehlern bis 60 s.
- Spieler werden **nie ungefragt** zusammengefuehrt oder verknuepft, ausser "neu anlegen" fuer einen Gruppen-Spieler ohne gleichnamigen lokalen Spieler.
- Namensvergleich (Eindeutigkeit, Vorschlaege): `name.trim().toLocaleLowerCase()`.
- Geteilt wird vom Spieler nur `playerName`; Vor- und Nachname verlassen das Geraet nie. Keine lokale Spieler-ID verlaesst das Geraet.
- Jede Aenderung muss in beiden Builds (Android/Windows, iOS/macOS) und im Web-Build laufen; neue Pakete mit `package-lock.json`, native Rechte ueber `app.json`; im PR-Text vermerken, damit die andere Umgebung `npm ci` + Build nachzieht.
- Vor jedem Commit: `npm run typecheck`, `npm run lint`, `npm test`. Quellcode-Dateien, die schon existieren, werden nach Repo-Regel nicht per Edit/Write-Tool, sondern in place geaendert (siehe globale CLAUDE.md von Thomas).
- Texte immer de und en (i18next, `src/presentation/i18n`).

## Review Focus

- Handy war lange offline und hat drei Spiele im selben Bogen eingetragen, waehrend ein anderes Handy zwei eingetragen hat: keine Doppelzaehlung, keine stille Umsortierung; die drei warten nacheinander auf Entscheidung (Task 5, Test `drei offline eingetragene Spiele warten hintereinander`).
- Antwort auf einen Push geht verloren, App wird beendet, beim Neustart wird erneut gesendet: Ausgang ueberlebt den Neustart, gleiche `clientChangeId`, kein Duplikat (Task 1 + Task 5, Test `Ausgang ueberlebt Neuladen`).
- Eigene, schon angewendete Aenderung kommt beim naechsten Pull zurueck: wird nicht ein zweites Mal angewendet, Runden bleiben gleich (Task 6, Test `eigenes Echo aendert nichts`).
- Geteilte Gruppe wird lokal mit "Boegen mitloeschen" geloescht: auf dem Server wird nichts geloescht (Task 8, Test `lokales Loeschen der Gruppe sendet nichts`).
- Beitritt, waehrend lokal schon ein gleichnamiger Spieler existiert und "neu anlegen" gewaehlt wird: Beitritt erst nach Umbenennen moeglich, nichts wird zusammengefuehrt (Task 10, Test `neu anlegen mit belegtem lokalem Namen verlangt neuen Namen`).

---

## File Structure

| Datei | Aufgabe |
|---|---|
| `src/data/sync/syncState.ts` | Typen der lokalen Sync-Daten + JSON-Abbildung |
| `src/data/sync/syncStateRepository.ts` | Persistenz (`sync_groups`, `sync_outbox`) ueber `LocalStorage` |
| `src/data/sync/syncApi.ts` | HTTP-Client fuer den Server, Fehlerklassen |
| `src/application/sync/payloads.ts` | Abbildung Gruppe/Bogen/Spiel/Spieler <-> Payload, Runden-Neuaufbau |
| `src/application/sync/captureChanges.ts` | Vergleich alt/neu -> logische Operationen |
| `src/application/sync/outbox.ts` | Ausgang: ChangeInputs bilden, Pakete, Ergebnisse auswerten |
| `src/application/sync/applyRemote.ts` | Eingang: ChangeRecords in lokale Daten uebernehmen |
| `src/application/sync/syncRunner.ts` | ein Abgleich-Durchgang (push dann pull) fuer eine Gruppe |
| `src/application/sync/syncStore.ts` | Zustand-Store: Status, Polling, Backoff, Entscheidungen |
| `src/application/sync/syncingRepositories.ts` | umhuellende Repositories (Aenderungen erfassen) |
| `src/application/sync/shareGroup.ts` | Teilen: Pruefung, Schluessel, Hochladen, Link |
| `src/application/sync/joinGroup.ts` | Beitreten: Link lesen, Stand holen, Spieler-Plan, anwenden |
| `src/application/sync/groupAdmin.ts` | Erneuern, fuer alle loeschen, lokal abkoppeln, Backup-Anteil |
| `src/application/sync/groupPlayers.ts` | Gruppennamen, Eindeutigkeit, Zusammenfuehren in der Gruppe, Gruppen je Spieler |
| `src/domain/models/appSettings.ts` | + `displayName` |
| `src/application/stores/repositories.ts` | Verdrahtung der umhuellenden Repositories |
| `src/application/stores/sheetGroupListStore.ts`, `sheetStore.ts` | Abkoppeln vor lokalem Loeschen, Spiel-Grenze |
| `src/application/export/exportService.ts`, `src/application/import/importApply.ts` | Sync-Verbindungen im Backup |
| `src/presentation/screens/sync/*` | Teilen-Dialog, Beitreten, Beitritts-Pruefung, Entscheidungsdialoge |
| `src/presentation/hooks/useGroupSync.ts` | Polling an Bildschirm und App-Zustand koppeln |
| `__tests__/application/sync/*.test.ts`, `__tests__/data/sync*.test.ts` | Tests |

---

### Task 1: Lokale Sync-Daten und Anzeigename

**Files:**
- Create: `src/data/sync/syncState.ts`, `src/data/sync/syncStateRepository.ts`
- Modify: `src/domain/models/appSettings.ts`, `src/application/stores/settingsStore.ts`, `src/application/stores/repositories.ts`
- Test: `__tests__/data/syncStateRepository.test.ts`, `__tests__/domain/appSettings.test.ts`

**Interfaces:**
- Produces (`syncState.ts`):
  - `type EntityKey = \`${SyncKind}:${string}\``
  - `interface PlayerLink { localPlayerId: string; groupName: string }`
  - `type GroupSyncStatus = 'shared' | 'unshared'`
  - `interface SharedGroupState { groupId: string; groupKey: string; adminToken: string | null; lastSeq: number; status: GroupSyncStatus; versions: Record<EntityKey, number>; playerLinks: Record<string, PlayerLink>; gameOrder: Record<string, string[]>; pausedRecords: ChangeRecord[]; uploadComplete: boolean; pendingKey: string | null }` — `playerLinks` Schluessel = Gruppen-Spieler-ID; `gameOrder[sheetId]` = Server-Reihenfolge der nicht geloeschten Spiel-IDs; `pausedRecords` = empfangene, noch nicht anwendbare Aenderungen (offene Spieler-Entscheidung).
  - `type Decision = { kind: 'numberTaken'; currentGameNumber: number; byDevice: string | null } | { kind: 'versionConflict'; serverVersion: number }`
  - `interface OutboxEntry { id: string; groupId: string; seqNo: number; change: ChangeInput; decision: Decision | null }` — `id` = `change.clientChangeId`; `seqNo` = lokale Eingabereihenfolge.
  - `sharedGroupStateToJson/FromJson`, `outboxEntryToJson/FromJson`.
- Produces (`syncStateRepository.ts`): `interface SyncStateRepository { loadGroup(groupId): Promise<SharedGroupState | null>; loadAllGroups(): Promise<readonly SharedGroupState[]>; saveGroup(s): Promise<void>; deleteGroup(groupId): Promise<void>; loadOutbox(groupId): Promise<readonly OutboxEntry[]>; saveOutboxEntry(e): Promise<void>; deleteOutboxEntry(id): Promise<void> }`, `createLocalSyncStateRepository(storage: LocalStorage)`; `loadOutbox` sortiert nach `seqNo`.
- Produces: `repositories.syncState()` und Override-Feld `syncState` in `_overrideRepositoriesForTest`.
- Produces: `AppSettings.displayName: string | null` (Fallback `null`), `settingsStore.setDisplayName(name: string | null): Promise<void>` (trimmt, leer -> null, max. 40 Zeichen).

- [ ] **Step 1: Failing tests:** `SharedGroupState JSON-Rundreise erhaelt alle Felder`; `loadOutbox liefert Eintraege einer Gruppe nach seqNo sortiert`; `Ausgang ueberlebt Neuladen` (neues Repository auf demselben In-Memory-Storage liest dieselben Eintraege); `appSettingsFromJson ohne displayName -> null`; `setDisplayName('  Anna ')` speichert `'Anna'`, `''` speichert `null`.
- [ ] **Step 2:** `npx jest syncStateRepository appSettings` -> FAIL.
- [ ] **Step 3:** Implementieren wie oben (Collections `sync_groups` mit Id `groupId`, `sync_outbox` mit Id `clientChangeId`).
- [ ] **Step 4:** Tests -> PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(sync): lokale Sync-Daten und Anzeigename`.

---

### Task 2: API-Client

**Files:**
- Create: `src/data/sync/syncApi.ts`
- Test: `__tests__/data/syncApi.test.ts`

**Interfaces:**
- Consumes: Typen aus `syncApiTypes.ts`.
- Produces:
  - `const SYNC_BASE_URL = 'https://mein-naechster-urlaub.de'`
  - `class SyncHttpError extends Error { status: number; error: string; index: number | null; retryAfterS: number | null }`
  - `class SyncOfflineError extends Error {}` (fetch wirft, Zeitlimit 15 s, oder Antwort ist kein JSON)
  - `interface SyncApi { createGroup(req: CreateGroupRequest): Promise<CreateGroupResponse>; push(key: string, changes: ChangeInput[]): Promise<PushResponse>; pullAll(key: string, after: number): Promise<{ seq: number; changes: ChangeRecord[] }>; rotate(key: string, adminToken: string, newKey: string): Promise<void>; deleteGroup(key: string, adminToken: string): Promise<void> }`
  - `createSyncApi(fetchImpl: typeof fetch = fetch, baseUrl = SYNC_BASE_URL): SyncApi` — `pullAll` liest Seiten, bis `hasMore` false ist.

- [ ] **Step 1: Failing tests** mit gefaelschtem `fetch`: `pullAll folgt hasMore ueber zwei Seiten und liefert seq der letzten Seite`; `404 -> SyncHttpError status 404 error not_found`; `429 mit Retry-After 60 -> retryAfterS 60`; `fetch wirft TypeError -> SyncOfflineError`; `HTML statt JSON -> SyncOfflineError`; `deleteGroup sendet X-Admin-Token und akzeptiert 204`.
- [ ] **Step 2:** `npx jest syncApi` -> FAIL.
- [ ] **Step 3:** Implementieren (`AbortController` fuer das Zeitlimit).
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): API-Client`.

---

### Task 3: Payload-Abbildung und Runden-Neuaufbau

**Files:**
- Create: `src/application/sync/payloads.ts`
- Test: `__tests__/application/sync/payloads.test.ts`

**Interfaces:**
- Produces:
  - `type IdMap = ReadonlyMap<string, string>` (lokal -> Gruppe bzw. Gruppe -> lokal)
  - `groupToPayload(g: SheetGroup): { name: string; type: string }`; `applyGroupPayload(g: SheetGroup, p: unknown): SheetGroup`
  - `playerToPayload(groupName: string): { playerName: string }`
  - `sheetToPayload(s: GameSheet, toGroup: IdMap): Record<string, unknown>` — Felder: `title`, `createdAt`, `playedAt` (ISO), `playerIds`, `stackingModeOverride`, `specialPointsOverride`, `substitutions`; `sheetFromPayload(id: string, groupId: string, p: unknown, toLocal: IdMap, games: readonly Game[]): GameSheet`
  - `gameToPayload(g: Game, toGroup: IdMap): Record<string, unknown>` (alle `Game`-Felder, `pointsByPlayerId`-Schluessel uebersetzt); `gameFromPayload(id: string, p: unknown, toLocal: IdMap): Game`
  - `rebuildRounds(gamesInOrder: readonly Game[], playerCount: 4 | 5): Round[]` — Abschnitte zu `playerCount === 5 ? 5 : 4`, `index` ab 0.
  - `class UnknownPlayerError extends Error { groupPlayerId: string }` — wirft, wenn eine ID nicht in der Map ist.
  - JSON-Serialisierung von Datumswerten und Enums ueber die bestehenden `*ToJson/*FromJson`-Helfer der Modelle, wo vorhanden.

- [ ] **Step 1: Failing tests:** `Spiel-Rundreise mit Uebersetzung erhaelt alle Felder inkl. pointsByPlayerId`; `leeres pointsByPlayerId bleibt Objekt, fehlendes bleibt undefined`; `rebuildRounds 9 Spiele bei 4 Spielern -> Runden 4,4,1`; `rebuildRounds 10 Spiele bei 5 Spielern -> 5,5`; `Bogen-Rundreise uebersetzt playerIds und Vertretungen`; `unbekannte Gruppen-Spieler-ID -> UnknownPlayerError mit ID`; `Payload eines Spiels mit 4 Spielern ist < 16384 Bytes`.
- [ ] **Step 2:** `npx jest payloads` -> FAIL.
- [ ] **Step 3:** Implementieren.
- [ ] **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Payload-Abbildung und Runden-Neuaufbau`.

---

### Task 4: Aenderungserkennung

**Files:**
- Create: `src/application/sync/captureChanges.ts`
- Test: `__tests__/application/sync/captureChanges.test.ts`

**Interfaces:**
- Produces:
  - `type SheetOp = { kind: 'sheetUpsert'; sheet: GameSheet } | { kind: 'sheetDelete'; sheetId: string } | { kind: 'gameAdd'; sheetId: string; game: Game } | { kind: 'gameUpdate'; sheetId: string; game: Game } | { kind: 'gameDelete'; sheetId: string; gameId: string }`
  - `diffSheet(before: GameSheet | null, after: GameSheet | null): SheetOp[]` — Bogenkopf geaendert (alle Felder ausser `rounds`, `updatedAt`, `dirty`) -> `sheetUpsert`; Spiele per `id` verglichen (inhaltlich per JSON); neue Spiele in Eingabereihenfolge als `gameAdd`; `before` null -> `sheetUpsert` + alle Spiele als `gameAdd`; `after` null -> `sheetDelete`.

- [ ] **Step 1: Failing tests:** `neues Spiel -> genau ein gameAdd`; `geaenderte Notiz -> gameUpdate`; `geloeschtes Spiel -> gameDelete`; `nur updatedAt/dirty geaendert -> keine Ops`; `Titel geaendert -> sheetUpsert`; `Bogen neu mit 3 Spielen -> sheetUpsert + 3 gameAdd in Reihenfolge`; `Bogen geloescht -> sheetDelete`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Aenderungserkennung fuer Boegen`.

---

### Task 5: Ausgang

**Files:**
- Create: `src/application/sync/outbox.ts`
- Test: `__tests__/application/sync/outbox.test.ts`

**Interfaces:**
- Consumes: `SheetOp` (Task 4), Payload-Funktionen (Task 3), `SharedGroupState`/`OutboxEntry` (Task 1).
- Produces:
  - `opsToEntries(state: SharedGroupState, ops: SheetOp[], ctx: { deviceName: string; nextSeqNo: number; localGameCount: (sheetId: string) => number; toGroup: IdMap }): OutboxEntry[]` — `gameAdd`: `baseVersion 0`, `expectedGameNumber` = `localGameCount(sheetId)` zum Zeitpunkt des Hinzufuegens (Anzahl inkl. dieses Spiels), `forceAppend false`; Update/Delete: `baseVersion` aus `state.versions`; `clientChangeId` = `newId()`.
  - `nextBatch(entries: readonly OutboxEntry[]): OutboxEntry[]` — hoechstens 20, nach `seqNo`; ein `gameAdd`-Eintrag ist **gesperrt**, wenn ein frueherer `gameAdd` desselben Bogens eine `decision` hat; Eintraege mit `decision` werden nie gesendet.
  - `applyPushResults(state, sent: OutboxEntry[], res: PushResponse): { state: SharedGroupState; remove: string[]; update: OutboxEntry[] }` — `applied`/`duplicate` -> entfernen, `versions` setzen, bei neuem Spiel ID an `gameOrder[sheetId]` anhaengen; `number_taken` -> `decision numberTaken` mit `currentGameNumber`; `version_conflict` -> bei `group`/`player` neuer Eintrag mit `baseVersion` = gemeldete Version (letzter gilt), sonst `decision versionConflict`.
  - `resolveNumberTaken(entry, choice: 'append' | 'discard', newExpected: number): OutboxEntry | null` — `append`: neue `clientChangeId`, `expectedGameNumber = newExpected`, `decision null`; `discard` -> null.
  - `resolveVersionConflict(entry, choice: 'resend' | 'takeServer', serverVersion: number): OutboxEntry | null`.

- [ ] **Step 1: Failing tests:** `nextBatch liefert hoechstens 20 in seqNo-Reihenfolge`; `drei offline eingetragene Spiele warten hintereinander` (erstes number_taken -> zweites und drittes desselben Bogens gesperrt, Spiel in anderem Bogen geht raus); `duplicate entfernt den Eintrag und setzt die Version`; `version_conflict bei group erzeugt Eintrag mit neuer baseVersion`; `resolveNumberTaken append vergibt neue clientChangeId`; `Ausgang ueberlebt Neuladen` (mit Repository aus Task 1: gesendete, unbeantwortete Eintraege werden mit derselben clientChangeId erneut geliefert).
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Ausgang mit Paketen, Sperre und Konfliktstatus`.

---

### Task 6: Eingang

**Files:**
- Create: `src/application/sync/applyRemote.ts`
- Test: `__tests__/application/sync/applyRemote.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3; lokale Daten ueber Parameter (keine Repositories direkt).
- Produces:
  - `interface LocalView { sheets: ReadonlyMap<string, GameSheet>; players: readonly Player[]; pendingGames: ReadonlyMap<string, readonly Game[]> }` — `pendingGames` = lokal eingetragene, noch nicht bestaetigte neue Spiele je Bogen (aus dem Ausgang).
  - `type PlayerQuestion = { kind: 'newGroupPlayer'; groupPlayerId: string; groupName: string; sameNameLocalId: string } | { kind: 'mergedGroupPlayers'; keptGroupId: string; droppedGroupId: string; localA: string; localB: string }`
  - `interface RemoteResult { state: SharedGroupState; sheetsToSave: GameSheet[]; sheetsToDelete: string[]; group: SheetGroup | null; playersToCreate: Player[]; notices: Notice[]; question: PlayerQuestion | null }`, `type Notice = { kind: 'groupRenamed' | 'playerRenamedInGroup'; text: string }`
  - `applyRemote(state, records: ChangeRecord[], local: LocalView, ownChangeIds: ReadonlySet<string>): RemoteResult` — in `seq`-Reihenfolge; Version kleiner/gleich `state.versions` -> ignorieren (Echo); neuer Gruppen-Spieler ohne gleichnamigen lokalen -> `playersToCreate` + Verknuepfung; mit gleichnamigem -> `question`, ab dort Rest in `pausedRecords`, `lastSeq` nur bis vor diesen Eintrag; Spiel-Tombstone -> aus `gameOrder`; Bogen neu aufbauen: `rebuildRounds([...gameOrder-Spiele, ...pendingGames], n)`; Spieler-Payload mit geaendertem Namen -> `PlayerLink.groupName` + Notice (lokaler Name bleibt, Entscheidung 1a); `group`-Payload -> Gruppenname uebernehmen + Notice.

- [ ] **Step 1: Failing tests:** `fremdes neues Spiel wird hinten angehaengt, eigene offene Spiele danach`; `eigenes Echo aendert nichts`; `Tombstone entfernt Spiel und Runden ruecken nach`; `unbekannter Spieler ohne Namensgleichheit wird angelegt und verknuepft`; `unbekannter Spieler mit gleichnamigem lokalem -> question, Rest pausiert, lastSeq davor`; `Gruppen-Umbenennung eines Spielers aendert nur groupName`; `Zusammenfuehren in der Gruppe bei verschiedenen lokalen Spielern -> question mergedGroupPlayers`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Eingang mit Uebersetzung, Echo-Erkennung und Spielerfragen`.

---

### Task 7: Abgleich-Durchgang und syncStore

**Files:**
- Create: `src/application/sync/syncRunner.ts`, `src/application/sync/syncStore.ts`
- Test: `__tests__/application/sync/syncRunner.test.ts`, `__tests__/application/sync/syncStore.test.ts`

**Interfaces:**
- Consumes: Tasks 1–6; `repositories.*()` (innere Repositories, siehe Task 8: `repositories.rawGameSheet()`, `repositories.rawSheetGroup()`).
- Produces:
  - `runSync(groupId: string, api: SyncApi): Promise<RunResult>`, `type RunResult = { kind: 'ok'; notices: Notice[]; question: PlayerQuestion | null; decisions: OutboxEntry[] } | { kind: 'offline' } | { kind: 'retryAfter'; seconds: number } | { kind: 'unshared'; reason: 'not_found' | 'gone' }` — Reihenfolge: Ausgang senden (Pakete bis leer oder nur gesperrte/entschiedene uebrig), dann `pullAll(after: lastSeq)`, `applyRemote`, Ergebnis ueber innere Repositories speichern, Spieler anlegen ueber `repositories.player()`. Bei `pausedRecords` und offener Frage: kein Pull, bis beantwortet.
  - `useSyncStore` mit State `byGroup: Record<string, { status: 'idle' | 'syncing' | 'offline' | 'unshared'; lastSyncAt: Date | null; decisions: OutboxEntry[]; question: PlayerQuestion | null; notices: Notice[] }>` und Aktionen `syncNow(groupId)`, `setFocus(groupId: string | null, mode: 'sheetOpen' | 'foreground' | 'background')`, `resolveNumberTaken(entryId, choice)`, `resolveVersionConflict(entryId, choice)`, `answerQuestion(groupId, answer: { link: string } | { createNew: string } | { mergeTo: string })`, `dismissNotice(groupId, index)`; Takt 3000/60000 ms laut Global Constraints, Backoff 3 s -> 6 -> 12 -> 24 -> 48 -> 60 s, Reset nach Erfolg; `retryAfter` setzt den naechsten Termin.
  - `setSyncApiForTest(api: SyncApi)`.

- [ ] **Step 1: Failing tests** (mit gefaelschter `SyncApi` und In-Memory-Storage): `runSync sendet Ausgang vor dem Pull`; `404 -> unshared not_found, lokale Daten bleiben`; `SyncOfflineError -> offline, Ausgang unveraendert`; `Backoff verdoppelt bis 60 s und setzt nach Erfolg zurueck` (jest fake timers); `Retry-After 30 verschiebt den naechsten Durchgang um 30 s`; `im Hintergrund kein Durchgang`; `resolveNumberTaken append sendet beim naechsten Durchgang mit neuer clientChangeId`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Abgleich-Durchgang und syncStore mit Polling und Backoff`.

---

### Task 8: Aenderungen an der Repository-Grenze erfassen

**Files:**
- Create: `src/application/sync/syncingRepositories.ts`
- Modify: `src/application/stores/repositories.ts`, `src/application/stores/sheetGroupListStore.ts`, `src/application/stores/sheetStore.ts`
- Test: `__tests__/application/sync/syncingRepositories.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 4, 5.
- Produces:
  - `wrapGameSheetRepository(inner: GameSheetRepository, deps: CaptureDeps): GameSheetRepository` und `wrapSheetGroupRepository(inner, deps)`; `CaptureDeps = { syncState: SyncStateRepository; deviceName: () => string; onQueued: (groupId: string) => void }`. `save(sheet)`: alten Stand laden; ist alter **oder** neuer `groupId` geteilt (`status 'shared'`), `diffSheet` -> Eintraege; Wechsel in geteilte Gruppe -> Bogen + alle Spiele (Erwartungsnummern 1..n); Wechsel heraus -> `sheetDelete` in der alten Gruppe. `delete(id)` eines geteilten Bogens -> `sheetDelete`. Gruppen-`save` mit neuem Namen/Typ -> `group`-Eintrag. Danach `onQueued` (syncStore startet einen Durchgang).
  - `repositories.gameSheet()`/`sheetGroup()` liefern die umhuellten, `repositories.rawGameSheet()`/`rawSheetGroup()` die inneren.
  - `syncStore.detachLocal(groupId)` (lokal abkoppeln: Sync-Daten und Ausgang der Gruppe loeschen), aufgerufen in `deleteWithSheetsDecoupled`/`deleteWithSheetsCascaded` **vor** dem Loeschen.
  - `canAddGame(sheet: GameSheet): boolean` (false, wenn Bogen in geteilter Gruppe und schon 100 nicht geloeschte Spiele); `sheetStore.addGame` wirft dann `SyncLimitError` (UI zeigt "neuen Bogen anlegen").

- [ ] **Step 1: Failing tests:** `Spiel in geteiltem Bogen hinzufuegen legt einen Eintrag an`; `Spiel in ungeteiltem Bogen legt nichts an`; `Bogen in geteilte Gruppe verschieben laedt Bogen und alle Spiele hoch`; `Bogen aus geteilter Gruppe nehmen erzeugt sheetDelete, lokale Kopie bleibt`; `lokales Loeschen der Gruppe sendet nichts` (Cascade-Variante: Ausgang leer, Sync-Daten weg); `101. Spiel im geteilten Bogen -> SyncLimitError`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren, Verdrahtung in `repositories.ts`. **Step 4:** PASS; gesamte Suite `npm test` gruen (bestehende Store-Tests duerfen sich nicht aendern).
- [ ] **Step 5: Commit** `feat(sync): Aenderungen an der Repository-Grenze erfassen`.

---

### Task 9: Teilen

**Files:**
- Create: `src/application/sync/shareGroup.ts`
- Test: `__tests__/application/sync/shareGroup.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3, 5, 7.
- Produces:
  - `type ShareProblem = { kind: 'duplicateNames'; names: string[] } | { kind: 'tooManySheets'; count: number } | { kind: 'sheetTooLong'; sheetId: string; title: string | null; games: number } | { kind: 'tooManyEntries'; count: number } | { kind: 'noDisplayName' }`
  - `checkShareable(groupId: string): Promise<ShareProblem[]>`
  - `newSecret(): string` (16 Bytes `Crypto.getRandomBytes`, hex)
  - `shareGroup(groupId: string, api: SyncApi): Promise<{ inviteLink: string }>` — 1. Schluessel, Token, Gruppen-Spieler-IDs (`newId()`), Verknuepfungen (`groupName` = lokaler `playerName`) **vor** dem Senden speichern (`uploadComplete false`); 2. `createGroup` mit `initial` = Gruppe + Spieler + Boegen (Kopf), so viele wie in 256 KB passen; 3. restliche Boegen und alle Spiele als Ausgangs-Eintraege (Erwartungsnummern 1..n je Bogen); 4. `uploadComplete true`, wenn Ausgang leer. Erneuter Aufruf mit vorhandenem Zustand setzt fort (gleiche Schluessel, gleiche `clientChangeId`s; Server antwortet idempotent).
  - `inviteLink(key: string): string`, `webJoinLink(key: string): string`.

- [ ] **Step 1: Failing tests:** `doppelte Namen (Anna/anna ) -> duplicateNames`; `Bogen mit 101 Spielen -> sheetTooLong`; `ohne Anzeigename -> noDisplayName`; `shareGroup legt Gruppe an und stellt Spiele in den Ausgang`; `Abbruch nach createGroup und erneuter Aufruf nutzt dieselben Schluessel`; `inviteLink(key) === 'https://mein-naechster-urlaub.de/g/' + key`; `Vor- und Nachname stehen in keinem gesendeten Payload`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Gruppe teilen`.

---

### Task 10: Beitreten

**Files:**
- Create: `src/application/sync/joinGroup.ts`
- Test: `__tests__/application/sync/joinGroup.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3, 6, 7.
- Produces:
  - `parseInviteKey(text: string): string | null` — akzeptiert vollen Link, `/g/<key>`, `#join=<key>`, nackten Schluessel; Leerraum egal; nur 32 Hex klein (Grossbuchstaben werden klein gemacht).
  - `interface JoinSnapshot { key: string; seq: number; records: ChangeRecord[] }`, `fetchSnapshot(key, api): Promise<JoinSnapshot>` (wirft `SyncHttpError` 404/410 weiter).
  - `interface PlayerProposal { groupPlayerId: string; groupName: string; suggestion: { link: string } | { createNew: string } }`, `buildJoinPlan(snapshot, localPlayers: readonly Player[]): { groupName: string; sheets: number; games: number; players: PlayerProposal[] }` — gleichnamiger lokaler Spieler -> `{ link: <localId> }`, sonst `{ createNew: groupName }`.
  - `validateJoinDecisions(decisions: Record<string, { link: string } | { createNew: string }>, localPlayers): string[]` — Liste der Gruppen-Spieler-IDs, deren `createNew`-Name lokal schon vergeben ist (Beitritt gesperrt, bis umbenannt) oder deren `link` doppelt auf denselben lokalen Spieler zeigt.
  - `applyJoin(snapshot, decisions): Promise<string>` (liefert `groupId`) — legt Spieler, Gruppe, Boegen (Runden neu gebaut) ueber innere Repositories an, speichert `SharedGroupState` (`adminToken null`, `uploadComplete true`); vorhandene lokale Daten bleiben unberuehrt; existiert die Gruppen-ID lokal schon (gleiches Geraet tritt erneut bei), wird ihr Stand durch den Server-Stand ersetzt.

- [ ] **Step 1: Failing tests:** `parseInviteKey erkennt Link, #join= und nackten Schluessel, lehnt 31 Zeichen ab`; `gleichnamiger lokaler Spieler wird nur vorgeschlagen` (buildJoinPlan liefert `link`, `applyJoin` ohne Entscheidungen wirft); `neu anlegen mit belegtem lokalem Namen verlangt neuen Namen`; `applyJoin baut Runden aus Server-Reihenfolge`; `applyJoin laesst andere lokale Gruppen und Boegen unveraendert`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Gruppe beitreten`.

---

### Task 11: Spieler in Gruppen

**Files:**
- Create: `src/application/sync/groupPlayers.ts`
- Test: `__tests__/application/sync/groupPlayers.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 5, 7.
- Produces:
  - `groupsOfPlayer(localPlayerId: string): Promise<{ groupId: string; name: string; shared: boolean; groupName: string | null }[]>` — lokale Gruppen, in deren Boegen der Spieler vorkommt, plus geteilte Gruppen mit Verknuepfung.
  - `isGroupNameFree(groupId: string, name: string, exceptGroupPlayerId?: string): Promise<boolean>`
  - `renameInGroup(groupId: string, groupPlayerId: string, name: string): Promise<void>` (Eintrag `player`; wirft `NameTakenError` bei belegtem Namen)
  - `addPlayerToSharedGroup(groupId: string, localPlayerId: string, groupName: string): Promise<string>` (neue Gruppen-Spieler-ID; wird aufgerufen, wenn ein geteilter Bogen einen bisher nicht verknuepften lokalen Spieler bekommt; `NameTakenError` bei belegtem Namen)
  - `linkPlayer(groupId, groupPlayerId, localPlayerId)`, `unlinkPlayer(groupId, groupPlayerId): Promise<string>` (legt neuen lokalen Spieler mit `groupName` an, schreibt Boegen der Gruppe lokal um, liefert dessen ID)
  - `mergeInGroup(groupId, keepGroupPlayerId, dropGroupPlayerId): Promise<void>` — schreibt alle Spiele und Boegen der Gruppe auf die bleibende ID um (als Ausgangs-Eintraege), Spieler-Tombstone fuer die andere.
  - `findDuplicateGroupNames(groupId): Promise<string[][]>` (Paare gleicher Namen nach Namensvergleich).

- [ ] **Step 1: Failing tests:** `groupsOfPlayer listet lokale und geteilte Gruppen`; `renameInGroup mit belegtem Namen -> NameTakenError`; `renameInGroup aendert lokalen Namen nicht`; `unlinkPlayer legt neuen lokalen Spieler an und nichts verwaist`; `mergeInGroup erzeugt Spiel-Updates und einen Spieler-Tombstone`; `findDuplicateGroupNames findet Bernd/bernd`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(sync): Spieler in geteilten Gruppen`.

---

### Task 12: Verwaltung, Abkoppeln und Backup

**Files:**
- Create: `src/application/sync/groupAdmin.ts`
- Modify: `src/application/export/exportService.ts`, `src/application/export/exportTypes.ts`, `src/application/import/importParser.ts`, `src/application/import/importApply.ts`
- Test: `__tests__/application/sync/groupAdmin.test.ts`, `__tests__/integration/exportImportRoundtrip.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 7.
- Produces:
  - `rotateKey(groupId, api): Promise<{ inviteLink: string }>` — neuen Schluessel erzeugen, **vor** dem Senden als `pendingKey` merken (Feld in `SharedGroupState`: `pendingKey: string | null`), nach Erfolg uebernehmen; Wiederholung mit demselben `pendingKey`.
  - `deleteForAll(groupId, api): Promise<void>` (danach `detachLocal`; lokale Daten bleiben)
  - `isAdmin(groupId): Promise<boolean>`
  - Backup: `ExportPayload.syncGroups?: { groupId: string; groupKey: string; adminToken: string | null; playerLinks: Record<string, PlayerLink> }[]` nur im Scope `backup`; `formatVersion` unveraendert, Feld optional. Import: fuer jede enthaltene Verbindung `SharedGroupState` mit `lastSeq 0`, leerem `gameOrder`/`versions`, `uploadComplete true` anlegen und Ausgang der Gruppe leeren; die Gruppen-Daten aus der Datei werden **nicht** gesendet, der naechste Durchgang liest den Server-Stand (Server gilt). `importApply` meldet `syncOutboxDiscarded: number`, damit die UI vorher warnt.

- [ ] **Step 1: Failing tests:** `rotateKey nach verlorener Antwort wiederholt mit demselben pendingKey`; `deleteForAll ohne Admin-Token -> Fehler, nichts gesendet`; `Backup enthaelt Verbindung mit Admin-Token`; `Backup-Import sendet nichts und setzt lastSeq 0`; `Gruppen- und Bogen-Export (nicht Backup) enthalten keine Sync-Daten`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementieren. **Step 4:** PASS (inkl. bestehender Rundreise-Tests).
- [ ] **Step 5: Commit** `feat(sync): Schluessel erneuern, fuer alle loeschen, Backup der Verbindungen`.

---

### Task 13: UI Teilen, Verwaltung, Anzeigename

**Files:**
- Create: `src/presentation/screens/sync/ShareGroupDialog.tsx`, `src/presentation/screens/sync/DisplayNameDialog.tsx`, `src/presentation/widgets/SyncStatusBadge.tsx`
- Modify: `src/presentation/screens/GroupManagementScreen.tsx`, `src/presentation/screens/SettingsScreen.tsx`, i18n de/en, `package.json`/`package-lock.json`
- Test: `__tests__/presentation/sync/shareProblemsText.test.ts`

**Interfaces:**
- Consumes: Tasks 7, 9, 12.
- Produces: in der Gruppenverwaltung je Gruppe: "Gruppe teilen" (ungeteilt) bzw. Statuszeile + "Einladen" (Link, QR, System-Teilen ueber `expo-sharing`/`Share`), "Schluessel erneuern" und "Gruppe fuer alle loeschen" nur bei `isAdmin`, "Nicht mehr teilen" fuer alle. Einstellungen: Feld "Dein Name in geteilten Gruppen". `shareProblemsText(problems: ShareProblem[], t): string[]` (rein, getestet).
- QR-Anzeige: Paket mit Web-Unterstuetzung waehlen (z. B. `react-native-qrcode-svg` + `react-native-svg` ueber `npx expo install`); im PR fuer die macOS-Umgebung vermerken.

- [ ] **Step 1: Failing test:** `shareProblemsText nennt doppelte Namen und zu lange Boegen` (de-Texte).
- [ ] **Step 2:** FAIL. **Step 3:** UI bauen, Paket installieren. **Step 4:** PASS; `npm run typecheck`, `npm run lint`; manuell: Teilen auf Android-Emulator (`npm run android`) zeigt Link und QR, Link oeffnet die Landingpage.
- [ ] **Step 5: Commit** `feat(sync): Gruppe teilen und verwalten (UI)`.

---

### Task 14: UI Beitreten (Link, QR-Scan, Web) und Spieler-Pruefung

**Files:**
- Create: `src/presentation/screens/sync/JoinGroupScreen.tsx`, `src/presentation/screens/sync/JoinReviewScreen.tsx`, `src/presentation/web/joinFromHash.ts` (+ `.web.ts`)
- Modify: `src/navigation/types.ts` (`JoinGroup: { key?: string } | undefined`, `JoinReview: { key: string }`), `App.tsx`, `src/presentation/screens/HomeScreen.tsx`, `app.json` (Kamera-Recht), i18n de/en, `package.json`/`package-lock.json`
- Test: `__tests__/presentation/sync/joinFromHash.test.ts`

**Interfaces:**
- Consumes: Task 10.
- Produces: Startbildschirm "Gruppe beitreten" -> Feld "Link einfuegen" + "QR-Code scannen" (nur nativ; Paket z. B. `expo-camera` mit Barcode-Scan, Recht in `app.json`); Pruefseite zeigt Gruppenname, Anzahl Boegen/Spiele, je Gruppen-Spieler Vorschlag mit Auswahl "verknuepfen mit …" / "neu anlegen als …" (Namensfeld), Knopf "Alle Vorschlaege uebernehmen", Fehlertexte aus `validateJoinDecisions`; davor Anzeigename (DisplayNameDialog). Web: `readJoinKeyFromHash(): string | null` liest `#join=`, entfernt es per `history.replaceState`; nativ liefert die Funktion `null`.

- [ ] **Step 1: Failing test:** `readJoinKeyFromHash liest den Schluessel und entfernt das Fragment` (jsdom-Umgebung per Docblock `@jest-environment jsdom`).
- [ ] **Step 2:** FAIL. **Step 3:** UI bauen. **Step 4:** PASS; typecheck, lint; manuell: Beitritt per eingefuegtem Link auf zweitem Emulator; Web-Build `npx expo start --web` mit `#join=<key>` oeffnet die Pruefseite.
- [ ] **Step 5: Commit** `feat(sync): Gruppe beitreten (UI)`.

---

### Task 15: UI Abgleich im Bogen, Entscheidungen, Spielerliste

**Files:**
- Create: `src/presentation/hooks/useGroupSync.ts`, `src/presentation/screens/sync/DecisionDialogs.tsx`, `src/presentation/screens/sync/PlayerQuestionDialog.tsx`
- Modify: `src/presentation/screens/SheetScreen.tsx`, `src/presentation/screens/PlayerManagementScreen.tsx`, `src/presentation/screens/AddGameScreen.tsx` (Spiel-Grenze, Namenspruefung bei neuem Spieler in geteiltem Bogen), i18n de/en
- Test: `__tests__/presentation/sync/decisionText.test.ts`

**Interfaces:**
- Consumes: Tasks 7, 8, 11.
- Produces:
  - `useGroupSync(groupId: string | null, mode: 'sheetOpen' | 'foreground')` — meldet Fokus an `syncStore.setFocus`, haengt an `AppState` (Hintergrund -> `background`).
  - Bogen: `SyncStatusBadge` ("synchron", "nicht synchron seit HH:MM", "nicht mehr geteilt"); offene Eintraege im Bogen markiert; Dialoge: `numberTakenText(entry, sittingOutName: string | null, t)` -> "Spiel 7 wurde gerade von Anna eingetragen. Als Spiel 8 hinzufuegen?" plus Hinweis auf neuen Aussetzer bei 5 Spielern und Knopf "Vorher bearbeiten"; Versionskonflikt mit beiden Staenden; Spielerfragen (`PlayerQuestion`) mit "verknuepfen" / "neu anlegen" / "dieselbe Person" / "umbenennen"; Notices als Snackbar.
  - Spielerliste: je Spieler die Gruppen aus `groupsOfPlayer` (geteilte erkennbar); Aktionen "Mit Gruppen-Spieler verknuepfen" / "Verknuepfung loesen"; lokales Umbenennen fragt je verknuepfter Gruppe "Auch in <Gruppe> umbenennen?".

- [ ] **Step 1: Failing tests:** `numberTakenText nennt Geraetenamen und neue Nummer`; `numberTakenText bei 5 Spielern nennt den neuen Aussetzer`.
- [ ] **Step 2:** FAIL. **Step 3:** UI bauen. **Step 4:** PASS; typecheck, lint, `npm test`; manuell mit zwei Geraeten gegen den echten Server: gleichzeitig "Spiel 7" eintragen -> Dialog auf dem zweiten; offline eintragen, wieder online -> Abgleich; `npm run android` laeuft.
- [ ] **Step 5: Commit** `feat(sync): Abgleich im Bogen, Entscheidungen und Spielerliste (UI)`.

---

## Self-Review

- **Spec-Abdeckung:** Teilen (T9, T13), Beitreten inkl. Web (T10, T14), Abgleich/Polling/Backoff/offline (T5–T8, T15), Spieler-Verknuepfung nie ungefragt (T6, T10, T11), Gruppen je Spieler (T11, T15), Namen je Gruppe 1a (T6, T11, T15), Eindeutigkeit und Zusammenfuehren in der Gruppe (T9, T11, T15), Konflikte Spiel/Bogen/Name (T5, T15), Reihenfolge wartender Spiele (T5), 5-Spieler-Hinweis (T15), Server-Grenzen (T8, T9), Boegen rein/raus, lokales Loeschen (T8), Admin, 404/410 (T7, T12), Backup (T12), Anzeigename (T1, T13).
- **Typkonsistenz:** `SharedGroupState.pendingKey` ist in T1 definiert (Standard `null`) und wird in T12 genutzt. `OutboxEntry`, `SheetOp`, `PlayerQuestion`, `Notice`, `RunResult` nur je einmal definiert.
- **Bewusst offen fuer den Ausfuehrenden:** Komponentenaufbau und Layout der Bildschirme, genaue Texte, Wahl der QR-Pakete im Rahmen der Build-Regeln.
