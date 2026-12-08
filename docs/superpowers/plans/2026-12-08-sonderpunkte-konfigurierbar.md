# Sonderpunkte konfigurierbar — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sieben Sorten Sonderpunkte sind als App-Standard und pro Spielbogen ein-/ausschaltbar; ausgeschaltete Sorten verschwinden aus der Spielerfassung; im Bogen verwendete Sorten bleiben immer an.

**Architecture:** Neues reines Domain-Modul `specialPoints.ts` (Sorten, Flag-Codes, Regel "verwendet ODER erlaubt"). Gespeichert wird die Liste der *deaktivierten* Sorten (`AppSettings.disabledSpecialPoints`, `GameSheet.specialPointsOverride`, `null` = Standard folgen), analog zu `defaultStackingMode`/`stackingModeOverride`. Die UI nutzt ein gemeinsames Schalter-Widget in Einstellungen, Neuer-Bogen-Maske und Bogen-Dialog; die Erfassung rendert je Seite nach Sorten-Reihenfolge.

**Tech Stack:** Expo/React Native, TypeScript strict, Zustand, React Native Paper, i18next, Jest.

**Spec:** [docs/superpowers/specs/2026-12-08-sonderpunkte-konfigurierbar-design.md](../specs/2026-12-08-sonderpunkte-konfigurierbar-design.md)

## Global Constraints

- Reihenfolge der Sorten überall gleich: `inTheDark`, `doppelkopf`, `fuchsGefangen`, `fuchsLetzterStich`, `karlchen`, `karlchenGefangen`, `dulleGefangen`.
- Ein Schalter je Sorte gilt für Re **und** Kontra (7 Schalter).
- Default: alle 7 an. Speichern als "deaktiviert"-Liste; fehlendes Feld = nichts deaktiviert; `formatVersion` unverändert.
- Regel: auswählbar = im Bogen verwendet ODER (Override ?? Standard) erlaubt. Verwendet zählt über alle Runden; Punkte-Spiele tragen keine Flags.
- Ansagen (`*Announced*`, `under90..schwarz`) bleiben immer sichtbar; gespeicherte Spiele ändern sich nie.
- Texte in `de.ts` und `en.ts`; npm (nicht pnpm/yarn); keine native Änderung.
- Vor dem Commit: `npm run typecheck`, `npm run lint`, `npm test`. **Ein einziger Commit** am Ende auf Branch `feat/sonderpunkte-konfigurierbar` (Nutzerwunsch), danach pushen und mergen.

## Review Focus

- Alter Bogen/alte Settings-Datei ohne neues Feld lädt: alles an (Test in Task 2).
- Standard sperrt Sorte, Bogen enthält sie schon (z. B. Import): effektiv an (Task 1).
- Einziges Spiel mit einer Sorte wird gelöscht: Schalter ist danach wieder änderbar, weil "verwendet" berechnet und nicht gespeichert wird (Task 1).
- Override-/Settings-JSON mit unbekannten oder doppelten Einträgen: ignorieren, kein Crash (Task 1).
- Alle 7 Sorten aus: Erfassung zeigt nur Ansagen/Stufe, kein leerer oder kaputter Block (Task 5).

---

### Task 1: Domain `specialPoints`

**Files:**
- Create: `src/domain/scoring/specialPoints.ts`
- Test: `__tests__/scoring/specialPoints.test.ts`

**Interfaces:**
- Produces:
  - `type SpecialPointKind = 'inTheDark' | 'doppelkopf' | 'fuchsGefangen' | 'fuchsLetzterStich' | 'karlchen' | 'karlchenGefangen' | 'dulleGefangen'`
  - `const SPECIAL_POINT_KINDS: readonly SpecialPointKind[]` (verbindliche Reihenfolge, s. Global Constraints)
  - `specialPointCodes(kind: SpecialPointKind): { re: readonly string[]; contra: readonly string[] }` — `inTheDark` → `reInTheDark`/`contraInTheDark`; `doppelkopf` → `*Doppelkopf1..4`; `fuchsGefangen` → `*Fuchs1..2`; übrige → `reX`/`contraX` (z. B. `reKarlchen`)
  - `kindOfFlagCode(code: string): SpecialPointKind | null`
  - `usedSpecialPoints(sheet: GameSheet): ReadonlySet<SpecialPointKind>`
  - `enabledSpecialPoints(sheet: GameSheet, defaultDisabled: readonly SpecialPointKind[]): ReadonlySet<SpecialPointKind>` = verwendet ∪ (alle − (`sheet.specialPointsOverride ?? defaultDisabled`))
  - `specialPointsFromJson(raw: unknown): readonly SpecialPointKind[]` (nur bekannte Strings, ohne Duplikate, Reihenfolge nach `SPECIAL_POINT_KINDS`; Nicht-Array → `[]`)
  - `specialPointsToJson(kinds: readonly SpecialPointKind[]): string[]`
- Consumes: `GameSheet.specialPointsOverride` aus Task 2 (Task 1 und 2 zusammen implementieren, Tests von Task 1 laufen erst nach Task 2 grün; Task-2-Schritt 1–3 zuerst).

- [ ] **Step 1: Failing tests** in `specialPoints.test.ts`: (a) `SPECIAL_POINT_KINDS` ist genau die 7 Sorten in der Reihenfolge; (b) `kindOfFlagCode('contraDulleGefangen') === 'dulleGefangen'`, `kindOfFlagCode('reFuchs2') === 'fuchsGefangen'`, `kindOfFlagCode('reAnnounced') === null`, `kindOfFlagCode('under90') === null`; (c) jeder Code aus `specialPointCodes` ist in `ALL_FLAGS` und `kindOfFlagCode` liefert zurück die Sorte (alle 7 Sorten, beide Seiten); (d) `usedSpecialPoints` findet `reKarlchen` in Runde 2; (e) `enabledSpecialPoints`: Standard `['karlchen']` → ohne Override fehlt `karlchen`; Override `[]` → alle 7; Bogen verwendet `karlchen` + Standard deaktiviert → `karlchen` enthalten; (f) Bogen mit einziger `karlchen`-Nutzung, Spiel entfernt (`removeGame`) → `karlchen` wieder deaktiviert; (g) `specialPointsFromJson(['karlchen','x','karlchen', 5])` → `['karlchen']`, `specialPointsFromJson('a')` → `[]`.
- [ ] **Step 2:** `npx jest __tests__/scoring/specialPoints.test.ts` → FAIL (Modul fehlt).
- [ ] **Step 3: Implement** die Signaturen oben in `specialPoints.ts`; Codes aus den Konstanten in `scoringRules.ts` (`.code`) ableiten, nicht als Strings duplizieren; Fuchs-/Doppelkopf-Ketten aus `fuchsSpec`/`doppelkopfSpec` in `src/presentation/screens/addGame/flagSpecs.ts` **nicht** importieren (Domain darf nicht von Presentation abhängen) — Konstanten direkt aus `scoringRules.ts` nehmen.
- [ ] **Step 4:** Tests laufen grün (nach Task 2).

### Task 2: Datenmodell `AppSettings` und `GameSheet`

**Files:**
- Modify: `src/domain/models/appSettings.ts`, `src/domain/models/gameSheet.ts` (Interface, `createGameSheet`, `GameSheetPatch`, `copyGameSheet`, `gameSheetToJson`, `gameSheetFromJson`)
- Modify (Testliterale): jede Datei in `__tests__`, die `stackingModeOverride: null,` in einem `GameSheet`-Literal setzt — dahinter `specialPointsOverride: null,` ergänzen (Dateien per `grep -rln "stackingModeOverride: null" __tests__`)
- Test: `__tests__/domain/gameSheet.test.ts`, `__tests__/domain/appSettings.test.ts` (neu falls fehlt)

**Interfaces:**
- Consumes: `SpecialPointKind`, `specialPointsFromJson`, `specialPointsToJson` (Task 1)
- Produces: `AppSettings.disabledSpecialPoints: readonly SpecialPointKind[]` (Fallback `[]`); `GameSheet.specialPointsOverride: readonly SpecialPointKind[] | null`; `GameSheetPatch.specialPointsOverride?: readonly SpecialPointKind[] | null` (Schlüssel vorhanden = setzen/löschen, wie `stackingModeOverride`)

- [ ] **Step 1: Failing tests:** (a) `copyGameSheet(sheet, { specialPointsOverride: ['karlchen'] })` setzt, Auslassen behält, `null` löscht; (b) JSON-Roundtrip mit `['karlchen','dulleGefangen']` bleibt gleich; (c) `gameSheetFromJson` ohne das Feld → `null`; mit Feld `[]` → `[]` (nicht `null`); (d) `appSettingsFromJson({})` → `disabledSpecialPoints` ist `[]`; Roundtrip mit `['inTheDark']`.
- [ ] **Step 2:** Tests laufen rot.
- [ ] **Step 3: Implement** die Modelländerungen. `createGameSheet` setzt `specialPointsOverride: null`. Im JSON nur schreiben als Array oder `null`.
- [ ] **Step 4:** `npm run typecheck` und `npm test` → alles grün (inkl. Task 1).

### Task 3: Stores

**Files:**
- Modify: `src/application/stores/settingsStore.ts`, `src/application/stores/sheetStore.ts`

**Interfaces:**
- Produces: `SettingsStoreState.setDisabledSpecialPoints(kinds: readonly SpecialPointKind[]): Promise<void>` (wie `setLanguage`: State setzen, `repositories.settings().save`); `SheetStoreState.setSpecialPointsOverride(kinds: readonly SpecialPointKind[] | null): Promise<void>` (wie `setStackingModeOverride`: `copyGameSheet(..., { specialPointsOverride })`, `persist`)

- [ ] **Step 1:** Beide Actions implementieren nach dem Muster der Nachbar-Actions; Typen im Store-State-Interface ergänzen.
- [ ] **Step 2:** `npm run typecheck` → ok. (Stores haben im Projekt keine eigenen Tests; Verhalten ist durch Task 2 abgedeckt.)

### Task 4: Gemeinsames Schalter-Widget, Texte, Einstellungen

**Files:**
- Create: `src/presentation/widgets/SpecialPointsSwitches.tsx`
- Modify: `src/presentation/screens/SettingsScreen.tsx`, `src/presentation/i18n/locales/de.ts`, `src/presentation/i18n/locales/en.ts`

**Interfaces:**
- Produces: `SpecialPointsSwitches(props: { disabled: readonly SpecialPointKind[]; locked?: ReadonlySet<SpecialPointKind>; onChange: (disabled: readonly SpecialPointKind[]) => void })` — rendert `SPECIAL_POINT_KINDS` in Reihenfolge als `Switch`-Zeilen (Label `t('specialPoints.<kind>')`); Sorten in `locked` stehen auf an, sind nicht bedienbar und zeigen `t('specialPoints.lockedHint')`; `onChange` liefert die neue Liste in `SPECIAL_POINT_KINDS`-Reihenfolge.
- i18n-Schlüssel (de / en): `specialPoints.title` "Sonderpunkte" / "Special points"; `specialPoints.hint` "Nicht aktivierte Sonderpunkte werden bei der Spielerfassung ausgeblendet." / "Special points that are off are hidden when entering a game."; `specialPoints.lockedHint` "Bereits im Bogen verwendet" / "Already used in this sheet"; `specialPoints.inTheDark` "In the dark"; `.doppelkopf` "Doppelkopf"; `.fuchsGefangen` "Fuchs gefangen" / "Fox caught"; `.fuchsLetzterStich` "Fuchs letzter Stich" / "Fox in last trick"; `.karlchen` "Karlchen"; `.karlchenGefangen` "Karlchen gefangen" / "Karlchen caught"; `.dulleGefangen` "Dulle gefangen" / "Dulle caught"; `sheet.menuSpecialPoints` "Sonderpunkte" / "Special points".

- [ ] **Step 1:** Widget und Texte anlegen.
- [ ] **Step 2:** In `SettingsScreen` nach dem Bockrunden-Abschnitt einen Abschnitt `specialPoints.title` + `hint` + `SpecialPointsSwitches` einfügen, gebunden an `state.value.disabledSpecialPoints` und `setDisabledSpecialPoints`.
- [ ] **Step 3:** `npm run typecheck`, `npm run lint` → 0 Fehler.

### Task 5: Spielerfassung nach Sorten rendern und filtern

**Files:**
- Modify: `src/presentation/screens/AddGameScreen.tsx` (je Seite die Liste aus `flagsByGroup` + `trailingChips` ersetzen), `FlagGroupSection`
- Modify: `src/presentation/screens/addGame/flagSpecs.ts` — `export function visibleSpecialPointKinds(enabled: ReadonlySet<SpecialPointKind>): readonly SpecialPointKind[]` (gefiltert, in `SPECIAL_POINT_KINDS`-Reihenfolge)
- Test: `__tests__/presentation/addGame/visibleSpecialPointKinds.test.ts`

**Interfaces:**
- Consumes: `enabledSpecialPoints`, `specialPointCodes`, `flagByCode` (Tasks 1–2), `settings.disabledSpecialPoints`
- Produces: in `Loaded` `const enabled = enabledSpecialPoints(sheet, settings.disabledSpecialPoints)`; je Seite (Re/Kontra) rendert die Spalte nach den Ansage-Chips die sichtbaren Sorten **in Reihenfolge**: `doppelkopf` → `StackingCounterChip` (`doppelkopfSpec`), `fuchsGefangen` → `StackingCounterChip` (`fuchsSpec`), alle anderen → `FlagChip` für den Code der Seite aus `specialPointCodes(kind)` (Flag über `flagByCode`). `FlagGroupSection` nimmt statt `flags`/`trailingChips` eine fertige Kinderliste (`children`).

- [ ] **Step 1: Failing test:** `visibleSpecialPointKinds(new Set(['karlchen','inTheDark']))` → `['inTheDark','karlchen']`; leere Menge → `[]`; alle 7 → Reihenfolge wie `SPECIAL_POINT_KINDS`.
- [ ] **Step 2:** Test rot, dann Funktion implementieren, Test grün.
- [ ] **Step 3:** `AddGameScreen` umbauen. `flagsByGroup`, `counterCodes` und der Import der nicht mehr benutzten Konstanten entfallen, soweit unbenutzt (Lint prüft). Konflikt-/Abhängigkeits-Logik (`onFlagToggled`, `FLAG_REQUIRES`, `isFlagBlockedByConflict`) bleibt unverändert. Beim Bearbeiten zählt das Spiel selbst als verwendet (kommt aus `sheet`).
- [ ] **Step 4:** Alle 7 aus → Spalten zeigen nur den Ansage-Chip; `npm run typecheck`, `npm run lint`, `npm test`.

### Task 6: Pro-Bogen-Einstellung (Neuer Bogen, Bogen-Menü)

**Files:**
- Modify: `src/presentation/screens/NewSheetScreen.tsx`, `src/presentation/screens/SheetScreen.tsx`
- Modify: `src/domain/scoring/specialPoints.ts` — ergänzen `overrideFor(chosenDisabled: readonly SpecialPointKind[], defaultDisabled: readonly SpecialPointKind[]): readonly SpecialPointKind[] | null` (`null`, wenn die Mengen gleich sind, sonst `chosenDisabled`)
- Test: `__tests__/scoring/specialPoints.test.ts` (ergänzen)

**Interfaces:**
- Consumes: `SpecialPointsSwitches`, `setSpecialPointsOverride`, `usedSpecialPoints`, `enabledSpecialPoints`, `overrideFor`

- [ ] **Step 1: Failing test** `overrideFor`: gleiche Mengen (auch in anderer Reihenfolge) → `null`; abweichend → die gewählte Liste.
- [ ] **Step 2:** Implementieren, Test grün.
- [ ] **Step 3: NewSheetScreen:** Abschnitt `specialPoints.title` mit `SpecialPointsSwitches`, vorbelegt mit `settings.disabledSpecialPoints`; beim Erstellen `specialPointsOverride: overrideFor(chosen, settings.disabledSpecialPoints)` in das Sheet-Objekt aufnehmen (neben `stackingModeOverride`).
- [ ] **Step 4: SheetScreen:** Menüeintrag `sheet.menuSpecialPoints` öffnet einen Dialog mit `SpecialPointsSwitches`; Anfangswert = `SPECIAL_POINT_KINDS` ohne `enabledSpecialPoints(sheet, default)`; `locked = usedSpecialPoints(sheet)`; "Anwenden" ruft `setSpecialPointsOverride(overrideFor(chosen, default))`, "Abbrechen" verwirft. Dialog-Aufbau wie der vorhandene Stacking-Dialog.
- [ ] **Step 5:** `npm run typecheck`, `npm run lint`, `npm test` grün.

### Task 7: Abschluss

- [ ] **Step 1:** Spec-Abgleich: Reihenfolge in Erfassung, Einstellungen, Bogen-Dialog identisch (alle nutzen `SPECIAL_POINT_KINDS`); Review-Focus-Fälle abgedeckt.
- [ ] **Step 2:** Branch `feat/sonderpunkte-konfigurierbar`, **ein** Commit (Spec, Plan und Code), Commit-Text mit Hinweis "keine native Änderung"; pushen; PR; mergen.
