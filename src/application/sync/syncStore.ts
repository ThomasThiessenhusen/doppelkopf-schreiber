import { create } from 'zustand';

import { repositories, setSyncQueuedListener } from '@/application/stores/repositories';
import type { Notice, PlayerQuestion } from '@/application/sync/applyRemote';
import {
  discardWithChain,
  relinkChain,
  resolveNumberTaken as resolveNumberTakenEntry,
  resolveVersionConflict as resolveVersionConflictEntry,
} from '@/application/sync/outbox';
import { withGroupLock } from '@/application/sync/groupLock';
import {
  gameFromPayload,
  sheetFromPayload,
  sheetWithGames,
  UnknownPlayerError,
} from '@/application/sync/payloads';
import { commitRewrite, planRewrite } from '@/application/sync/playerRewrite';
import { emitSheetsChanged, subscribeSheetsChanged } from '@/application/sync/sheetEvents';
import { resumeShare } from '@/application/sync/shareGroup';
import { EntryGoneError, NoOpenQuestionError } from '@/application/sync/syncErrors';
import { runSync, type RunResult } from '@/application/sync/syncRunner';
import { createSyncApi, SyncHttpError, SyncOfflineError, type SyncApi } from '@/data/sync/syncApi';
import type { OutboxEntry } from '@/data/sync/syncState';
import { allGames } from '@/domain/models/gameSheet';
import { createPlayer } from '@/domain/models/player';

export { subscribeSheetsChanged, withGroupLock };

export type GroupSyncView = {
  /** 'sharing': Teilen noch nicht abgeschlossen (Gruppe auf dem Server nicht sicher angelegt). */
  status: 'idle' | 'syncing' | 'sharing' | 'offline' | 'unshared';
  lastSyncAt: Date | null;
  decisions: OutboxEntry[];
  question: PlayerQuestion | null;
  notices: Notice[];
};

export type FocusMode = 'sheetOpen' | 'foreground' | 'background';

export type QuestionAnswer = { link: string } | { createNew: string } | { mergeTo: string };

export interface SyncStoreState {
  byGroup: Record<string, GroupSyncView>;
  /** Sofortiger Durchgang (laeuft schon einer, folgt direkt danach ein weiterer). */
  syncNow: (groupId: string) => Promise<void>;
  setFocus: (groupId: string | null, mode: FocusMode) => void;
  resolveNumberTaken: (entryId: string, choice: 'append' | 'discard') => Promise<void>;
  resolveVersionConflict: (entryId: string, choice: 'resend' | 'takeServer') => Promise<void>;
  /** Vom Server abgelehnten Eintrag verwerfen (samt Kette; nie angenommenes Spiel auch lokal). */
  resolveRejected: (entryId: string) => Promise<void>;
  answerQuestion: (groupId: string, answer: QuestionAnswer) => Promise<void>;
  dismissNotice: (groupId: string, index: number) => void;
  /** Lokal abkoppeln: Sync-Daten und Ausgang der Gruppe loeschen (nichts wird gesendet). */
  detachLocal: (groupId: string) => Promise<void>;
  /**
   * "Nicht mehr teilen" (Ruling 32 (6)): Status 'unshared', Ausgang verworfen (nichts wird
   * gesendet); der State bleibt, damit ein Wiederbeitritt per Ruling 24 moeglich ist.
   */
  unshareLocal: (groupId: string) => Promise<void>;
}

/** Takt bei offenem Bogen der Gruppe bzw. sonst im Vordergrund. */
export const FAST_INTERVAL_MS = 3000;
export const SLOW_INTERVAL_MS = 60000;
const BACKOFF_START_MS = 3000;
const BACKOFF_MAX_MS = 60000;

const EMPTY: GroupSyncView = {
  status: 'idle',
  lastSyncAt: null,
  decisions: [],
  question: null,
  notices: [],
};

// --- Modulzustand (kein React) ---
let api: SyncApi = createSyncApi();
let focus: { groupId: string | null; mode: FocusMode } = { groupId: null, mode: 'background' };
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const failures = new Map<string, number>();
const running = new Map<string, Promise<void>>();
const again = new Set<string>();
/** Erhoeht sich bei jedem Zuruecksetzen; alte Durchgaenge planen danach nichts mehr ein. */
let generation = 0;

function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function intervalFor(groupId: string): number | null {
  if (focus.mode === 'background') return null;
  return focus.mode === 'sheetOpen' && focus.groupId === groupId
    ? FAST_INTERVAL_MS
    : SLOW_INTERVAL_MS;
}

function clearTimer(groupId: string): void {
  const t = timers.get(groupId);
  if (t !== undefined) clearTimeout(t);
  timers.delete(groupId);
}

function schedule(groupId: string, delayMs: number): void {
  clearTimer(groupId);
  timers.set(
    groupId,
    setTimeout(() => {
      timers.delete(groupId);
      void useSyncStore.getState().syncNow(groupId);
    }, delayMs),
  );
}

/** Naechster Termin nach einem Durchgang; `null` = keiner. */
function nextDelay(groupId: string, result: RunResult): number | null {
  const interval = intervalFor(groupId);
  if (interval === null || result.kind === 'unshared') return null;
  if (result.kind === 'ok') {
    failures.delete(groupId);
    return interval;
  }
  if (result.kind === 'retryAfter') return result.seconds * 1000;
  const n = (failures.get(groupId) ?? 0) + 1;
  failures.set(groupId, n);
  const backoff = Math.min(BACKOFF_START_MS * 2 ** (n - 1), BACKOFF_MAX_MS);
  // Backoff macht den Takt nie schneller als im Normalbetrieb.
  return Math.max(backoff, interval);
}

/** Sucht einen Ausgangseintrag in allen Gruppen. */
async function findEntry(
  entryId: string,
): Promise<{ entry: OutboxEntry; all: readonly OutboxEntry[] }> {
  for (const g of await repositories.syncState().loadAllGroups()) {
    const all = await repositories.syncState().loadOutbox(g.groupId);
    const entry = all.find((e) => e.id === entryId);
    if (entry !== undefined) return { entry, all };
  }
  throw new EntryGoneError(`Ausgangseintrag ${entryId} nicht gefunden`);
}

/**
 * Fuehrt `fn` im Gruppen-Lock mit dem frisch gelesenen Eintrag aus (Ruling 15 c/d); liefert die
 * Gruppen-ID fuer den anschliessenden Durchgang.
 */
async function withEntry(
  entryId: string,
  fn: (entry: OutboxEntry, all: readonly OutboxEntry[]) => Promise<void>,
): Promise<string> {
  const { entry } = await findEntry(entryId);
  await withGroupLock(entry.groupId, async () => {
    const fresh = await findEntry(entryId);
    await fn(fresh.entry, fresh.all);
  });
  return entry.groupId;
}

/** Neues, noch nie angenommenes Spiel (lebt nur lokal, solange der Eintrag nicht bestaetigt ist). */
function isUnconfirmedGameAdd(e: OutboxEntry): boolean {
  const c = e.change;
  return c.kind === 'game' && !c.deleted && c.baseVersion === 0 && c.expectedGameNumber !== null;
}

/** Verwirft `entry` samt Kette; ein nie angenommenes Spiel wird vorher lokal entfernt (Ruling 15 f). */
async function discardEntry(entry: OutboxEntry, all: readonly OutboxEntry[]): Promise<void> {
  if (isUnconfirmedGameAdd(entry) && entry.change.sheetId !== null) {
    await removeLocalGame(entry.change.sheetId, entry.change.entityId);
  }
  await replaceEntry(entry, all, null);
}

/**
 * Ersetzt `entry` durch `replacement` (neue clientChangeId) und haengt wartende Folge-Eintraege
 * um bzw. verwirft `entry` samt Kette — in einem Schritt (Ruling 7).
 */
async function replaceEntry(
  entry: OutboxEntry,
  all: readonly OutboxEntry[],
  replacement: OutboxEntry | null,
): Promise<void> {
  const sync = repositories.syncState();
  if (replacement === null) {
    for (const id of discardWithChain(all, entry.id)) await sync.deleteOutboxEntry(id);
    return;
  }
  await sync.saveOutboxEntry(replacement);
  for (const e of relinkChain(all, entry.id, replacement.id)) await sync.saveOutboxEntry(e);
  await sync.deleteOutboxEntry(entry.id);
}

/**
 * Ruling 32 (2): "Meinen Stand erneut senden" schreibt den eigenen Stand lokal zurueck (der Pull hat
 * ihn mit dem fremden ueberschrieben; das Echo nach dem Senden wird uebersprungen). Massgeblich ist
 * das letzte eigene Kettenglied derselben Entitaet. Der Aufrufer haelt den Gruppen-Lock.
 */
async function writeBackOwn(entry: OutboxEntry, all: readonly OutboxEntry[]): Promise<void> {
  const c = entry.change;
  const chain = new Set(discardWithChain(all, entry.id));
  const last =
    all
      .filter(
        (e) => chain.has(e.id) && e.change.kind === c.kind && e.change.entityId === c.entityId,
      )
      .sort((a, b) => b.seqNo - a.seqNo)[0] ?? entry;
  const state = await repositories.syncState().loadGroup(entry.groupId);
  if (state === null) return;
  const toLocal = new Map(
    Object.entries(state.playerLinks).map(([g, l]) => [g, l.localPlayerId] as const),
  );
  const sheets = repositories.rawGameSheet();
  try {
    if (c.kind === 'game' && c.sheetId !== null) {
      const sheet = await sheets.load(c.sheetId);
      if (sheet === null || sheet.groupId !== entry.groupId) return;
      const games = [...allGames(sheet)];
      const i = games.findIndex((g) => g.id === c.entityId);
      if (i < 0) return;
      if (last.change.deleted) games.splice(i, 1);
      else games[i] = gameFromPayload(c.entityId, last.change.payload, toLocal);
      await sheets.save({ ...sheetWithGames(sheet, games), dirty: false });
      emitSheetsChanged([sheet.id]);
    } else if (c.kind === 'sheet') {
      const sheet = await sheets.load(c.entityId);
      if (sheet === null || sheet.groupId !== entry.groupId) return;
      if (last.change.deleted) {
        await sheets.delete(sheet.id);
      } else {
        const own = sheetFromPayload(sheet.id, entry.groupId, last.change.payload, toLocal, [
          ...allGames(sheet),
        ]);
        await sheets.save({ ...own, updatedAt: sheet.updatedAt });
      }
      emitSheetsChanged([sheet.id]);
    }
  } catch (e) {
    // Nicht uebersetzbar (Spieler-Verknuepfung inzwischen weg): Senden nicht blockieren.
    if (!(e instanceof UnknownPlayerError)) throw e;
    console.warn('Eigener Stand nicht lokal darstellbar', e);
  }
}

/**
 * true, wenn das Loeschen eines Bogens der Gruppe `fromGroupId` bzw. sein Verschieben nach
 * `toGroupId` den Bogen bei allen Mitspielern entfernt (Gruppe geteilt, Ruling 32 (1)).
 */
export async function removalReachesOthers(
  fromGroupId: string | null,
  action: { kind: 'delete' } | { kind: 'move'; toGroupId: string | null },
): Promise<boolean> {
  if (fromGroupId === null) return false;
  if (action.kind === 'move' && action.toGroupId === fromGroupId) return false;
  const state = await repositories.syncState().loadGroup(fromGroupId);
  return state !== null && state.status === 'shared';
}

/** Entfernt ein verworfenes, nie angenommenes Spiel aus dem lokalen Bogen (inneres Repository). */
async function removeLocalGame(sheetId: string, gameId: string): Promise<void> {
  const sheet = await repositories.rawGameSheet().load(sheetId);
  if (sheet === null) return;
  const games = [...allGames(sheet)].filter((g) => g.id !== gameId);
  await repositories.rawGameSheet().save(sheetWithGames(sheet, games));
  emitSheetsChanged([sheetId]);
}

/**
 * Verwirft den ganzen Ausgang einer Gruppe (Backup-Import, Ruling 28 b); ein nie angenommenes Spiel
 * verschwindet dabei auch lokal. Der Aufrufer haelt den Gruppen-Lock.
 */
export async function discardOutbox(groupId: string): Promise<number> {
  const sync = repositories.syncState();
  const all = await sync.loadOutbox(groupId);
  for (const e of all) {
    if (isUnconfirmedGameAdd(e) && e.change.sheetId !== null) {
      await removeLocalGame(e.change.sheetId, e.change.entityId);
    }
  }
  for (const e of all) await sync.deleteOutboxEntry(e.id);
  return all.length;
}

export const useSyncStore = create<SyncStoreState>((set, get) => {
  const patch = (groupId: string, p: Partial<GroupSyncView>): void => {
    set((s) => ({
      byGroup: { ...s.byGroup, [groupId]: { ...(s.byGroup[groupId] ?? EMPTY), ...p } },
    }));
  };

  async function once(groupId: string): Promise<void> {
    const gen = generation;
    clearTimer(groupId);
    const state = await repositories.syncState().loadGroup(groupId);
    // Ruling 20 (c): nicht fertig geteilte Gruppe -> Teilen fortsetzen statt abgleichen.
    const sharing = state !== null && state.status === 'shared' && !state.serverCreated;
    patch(groupId, { status: sharing ? 'sharing' : 'syncing' });
    let result: RunResult;
    let failure: Notice | null = null;
    try {
      result = sharing
        ? await resumeOnce(groupId)
        : await withGroupLock(groupId, () => runSync(groupId, api));
    } catch (e) {
      // Ruling 15 (e): unerwarteter Fehler (z. B. Speicher) nie still — Warnung, Hinweis, Backoff.
      console.warn('Abgleich fehlgeschlagen', groupId, e);
      failure = { kind: 'syncError', text: e instanceof Error ? e.message : String(e) };
      result = { kind: 'offline' };
    }
    if (gen !== generation) return;
    if (failure !== null) {
      const prev = get().byGroup[groupId] ?? EMPTY;
      // Gleicher Fehler bei jedem Wiederholen: Hinweis nur einmal.
      if (prev.notices.at(-1)?.text !== failure.text) {
        patch(groupId, { notices: [...prev.notices, failure] });
      }
    }
    switch (result.kind) {
      case 'ok': {
        emitSheetsChanged(result.changedSheetIds);
        const prev = get().byGroup[groupId] ?? EMPTY;
        patch(groupId, {
          status: 'idle',
          lastSyncAt: new Date(),
          decisions: result.decisions,
          question: result.question,
          notices: [...prev.notices, ...result.notices],
        });
        break;
      }
      case 'offline':
        patch(groupId, { status: 'offline' });
        break;
      case 'retryAfter':
        patch(groupId, { status: 'idle' });
        break;
      case 'unshared':
        patch(groupId, { status: 'unshared' });
        break;
    }
    if (sharing && result.kind !== 'ok') patch(groupId, { status: 'sharing' });
    // Ruling 32 (5): Push-Grenze erreicht -> sofort weiterer Durchgang (Lock ist dazwischen frei).
    if (result.kind === 'ok' && result.more) again.add(groupId);
    const delay = nextDelay(groupId, result);
    if (delay !== null && !again.has(groupId)) schedule(groupId, delay);
  }

  /**
   * Setzt ein abgebrochenes Teilen fort (Ruling 20 c). Offline und 429 gehen in den normalen
   * Backoff; andere Fehler wirft es (Hinweis + Backoff in `once`). Nach Erfolg stoesst das Teilen
   * selbst den ersten Abgleich an.
   */
  async function resumeOnce(groupId: string): Promise<RunResult> {
    try {
      await resumeShare(groupId, api);
    } catch (e) {
      if (e instanceof SyncOfflineError) return { kind: 'offline' };
      if (e instanceof SyncHttpError && e.status === 429) {
        return { kind: 'retryAfter', seconds: e.retryAfterS ?? 60 };
      }
      throw e;
    }
    return {
      kind: 'ok',
      notices: [],
      question: null,
      decisions: [],
      changedSheetIds: [],
      more: false,
    };
  }

  return {
    byGroup: {},

    syncNow(groupId) {
      const cur = running.get(groupId);
      if (cur !== undefined) {
        again.add(groupId);
        return cur;
      }
      const p = (async () => {
        try {
          do {
            again.delete(groupId);
            await once(groupId);
          } while (again.has(groupId));
        } finally {
          running.delete(groupId);
        }
      })();
      running.set(groupId, p);
      return p;
    },

    setFocus(groupId, mode) {
      const wasBackground = focus.mode === 'background';
      focus = { groupId, mode };
      if (mode === 'background') {
        for (const id of [...timers.keys()]) clearTimer(id);
        return;
      }
      const gen = generation;
      void (async () => {
        const groups = await repositories.syncState().loadAllGroups();
        if (gen !== generation || focus.mode === 'background') return;
        for (const g of groups) {
          if (g.status === 'unshared') {
            patch(g.groupId, { status: 'unshared' });
            continue;
          }
          if (running.has(g.groupId)) continue;
          if (wasBackground || g.groupId === groupId) schedule(g.groupId, 0);
          else if (!timers.has(g.groupId)) schedule(g.groupId, intervalFor(g.groupId)!);
        }
      })();
    },

    async resolveNumberTaken(entryId, choice) {
      const groupId = await withEntry(entryId, async (entry, all) => {
        if (entry.decision?.kind !== 'numberTaken') {
          throw new EntryGoneError('keine offene Spielnummer-Frage');
        }
        if (choice === 'discard') {
          await discardEntry(entry, all);
          return;
        }
        const state = await repositories.syncState().loadGroup(entry.groupId);
        const sheetId = entry.change.sheetId;
        const known =
          state !== null && sheetId !== null ? (state.gameOrder[sheetId]?.length ?? 0) : 0;
        const expected = Math.max(entry.decision.currentGameNumber, known + 1);
        await replaceEntry(entry, all, resolveNumberTakenEntry(entry, choice, expected));
      });
      await get().syncNow(groupId);
    },

    async resolveVersionConflict(entryId, choice) {
      const groupId = await withEntry(entryId, async (entry, all) => {
        if (entry.decision?.kind !== 'versionConflict') {
          throw new EntryGoneError('kein offener Versionskonflikt');
        }
        if (choice === 'resend') await writeBackOwn(entry, all);
        await replaceEntry(
          entry,
          all,
          resolveVersionConflictEntry(entry, choice, entry.decision.serverVersion),
        );
      });
      await get().syncNow(groupId);
    },

    async resolveRejected(entryId) {
      const groupId = await withEntry(entryId, async (entry, all) => {
        if (entry.decision?.kind !== 'rejected') throw new EntryGoneError('kein abgelehnter Eintrag');
        await discardEntry(entry, all);
      });
      await get().syncNow(groupId);
    },

    async answerQuestion(groupId, answer) {
      await withGroupLock(groupId, async () => {
        const question = get().byGroup[groupId]?.question ?? null;
        if (question === null) throw new NoOpenQuestionError();
        const sync = repositories.syncState();
        const state = await sync.loadGroup(groupId);
        if (state === null) throw new Error(`Gruppe ${groupId} ist nicht geteilt`);
        const links = { ...state.playerLinks };
        const players = await repositories.player().loadAll();
        let rewrite: Awaited<ReturnType<typeof planRewrite>> = [];

        if (question.kind === 'newGroupPlayer' && 'link' in answer) {
          if (!players.some((p) => p.id === answer.link))
            throw new Error('lokaler Spieler unbekannt');
          if (Object.values(links).some((l) => l.localPlayerId === answer.link)) {
            throw new Error('lokaler Spieler ist in dieser Gruppe schon verknuepft');
          }
          links[question.groupPlayerId] = {
            localPlayerId: answer.link,
            groupName: question.groupName,
          };
        } else if (question.kind === 'newGroupPlayer' && 'createNew' in answer) {
          const name = answer.createNew.trim();
          if (name === '') throw new Error('Spielername fehlt');
          if (players.some((p) => nameKey(p.playerName) === nameKey(name))) {
            throw new Error(`Spielername ${name} ist schon vergeben`);
          }
          const created = createPlayer({ playerName: name });
          await repositories.player().save(created);
          links[question.groupPlayerId] = {
            localPlayerId: created.id,
            groupName: question.groupName,
          };
        } else if (question.kind === 'mergedGroupPlayers' && 'mergeTo' in answer) {
          if (answer.mergeTo !== question.localA && answer.mergeTo !== question.localB) {
            throw new Error('Ziel muss einer der beiden verknuepften Spieler sein');
          }
          // Beide Gruppen-IDs zeigen danach auf den gewaehlten lokalen Spieler; die entfernte
          // ist nur noch Alias (wird nie gesendet, Ruling 16 c).
          for (const id of [question.keptGroupId, question.droppedGroupId]) {
            const l = links[id];
            if (l !== undefined) links[id] = { ...l, localPlayerId: answer.mergeTo };
          }
          const dropped = links[question.droppedGroupId];
          if (dropped !== undefined) {
            links[question.droppedGroupId] = { ...dropped, aliasOf: question.keptGroupId };
          }
          // Ruling 32 (4): die Boegen der Gruppe nennen danach nur noch den gewaehlten Spieler
          // (die Zusammenfuehr-Updates kamen schon mit dem anderen an); nichts wird gesendet.
          const other = answer.mergeTo === question.localA ? question.localB : question.localA;
          rewrite = await planRewrite(groupId, other, answer.mergeTo);
        } else {
          throw new Error('Antwort passt nicht zur Frage');
        }

        await commitRewrite(state, { ...state, playerLinks: links }, [], rewrite);
        if (rewrite.length > 0) emitSheetsChanged(rewrite.map((p) => p.after.id));
        patch(groupId, { question: null });
      });
      await get().syncNow(groupId);
    },

    dismissNotice(groupId, index) {
      const cur = get().byGroup[groupId];
      if (cur === undefined) return;
      patch(groupId, { notices: cur.notices.filter((_, i) => i !== index) });
    },

    async detachLocal(groupId) {
      await withGroupLock(groupId, async () => {
        const sync = repositories.syncState();
        // Zuerst den State: ohne ihn wird die Gruppe nicht mehr abgeglichen.
        await sync.deleteGroup(groupId);
        for (const e of await sync.loadOutbox(groupId)) await sync.deleteOutboxEntry(e.id);
      });
      again.delete(groupId);
      await running.get(groupId);
      clearTimer(groupId);
      failures.delete(groupId);
      set((s) => {
        const { [groupId]: _removed, ...rest } = s.byGroup;
        return { byGroup: rest };
      });
    },

    async unshareLocal(groupId) {
      await withGroupLock(groupId, async () => {
        const sync = repositories.syncState();
        const state = await sync.loadGroup(groupId);
        if (state === null) return;
        // Zuerst der Status: 'unshared' wird weder abgeglichen noch erfasst. pendingKey weg, damit
        // keine Schluesselerneuerung die Gruppe wieder auf 'shared' setzt (Ruling 28 a).
        await sync.saveGroup({ ...state, status: 'unshared', pendingKey: null });
        for (const e of await sync.loadOutbox(groupId)) await sync.deleteOutboxEntry(e.id);
      });
      again.delete(groupId);
      await running.get(groupId);
      clearTimer(groupId);
      failures.delete(groupId);
      patch(groupId, { status: 'unshared', decisions: [], question: null });
    },
  };
});

// Jede erfasste lokale Aenderung einer geteilten Gruppe startet einen Durchgang.
setSyncQueuedListener((groupId) => {
  void useSyncStore.getState().syncNow(groupId);
});

/**
 * Test-Hilfe: ersetzt die SyncApi und setzt Takt, Backoff, Fokus und Store-Zustand zurueck.
 */
export function setSyncApiForTest(next: SyncApi): void {
  api = next;
  generation += 1;
  for (const id of [...timers.keys()]) clearTimer(id);
  failures.clear();
  running.clear();
  again.clear();
  focus = { groupId: null, mode: 'background' };
  useSyncStore.setState({ byGroup: {} });
}
