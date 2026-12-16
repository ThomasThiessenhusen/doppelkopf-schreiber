import { create } from 'zustand';

import type { Game } from '@/domain/models/game';
import {
  copyGameSheet,
  removeGame as removeSheetGame,
  replaceGame as replaceSheetGame,
  sheetWithGame,
  type GameSheet,
} from '@/domain/models/gameSheet';
import { isValidSubstitutionList, type Substitution } from '@/domain/models/substitution';
import type { BockStackingMode } from '@/domain/scoring/bockStackingMode';
import type { SpecialPointKind } from '@/domain/scoring/specialPoints';
import {
  asyncData,
  asyncError,
  asyncLoading,
  type AsyncState,
} from '@/application/stores/asyncState';
import { repositories } from '@/application/stores/repositories';
import { useSheetListStore } from '@/application/stores/sheetListStore';
import { subscribeSheetsChanged } from '@/application/sync/sheetEvents';
import { canAddGame, SyncLimitError } from '@/application/sync/syncingRepositories';

export interface SheetStoreState {
  state: AsyncState<GameSheet>;
  load: (sheetId: string) => Promise<void>;
  /** Wirft SyncLimitError, wenn der geteilte Bogen schon 100 Spiele hat. */
  addGame: (game: Game) => Promise<void>;
  updateGame: (game: Game) => Promise<void>;
  deleteGame: (gameId: string) => Promise<void>;
  renameSheet: (title: string | null) => Promise<void>;
  setPlayedAt: (playedAt: Date) => Promise<void>;
  setStackingModeOverride: (mode: BockStackingMode | null) => Promise<void>;
  setSpecialPointsOverride: (kinds: readonly SpecialPointKind[] | null) => Promise<void>;
  setGroup: (groupId: string | null) => Promise<void>;
  /** Wirft, wenn die Liste fuer diesen Bogen ungueltig ist. */
  setSubstitutions: (subs: readonly Substitution[]) => Promise<void>;
}

/** Liegt der Bogen in einer geteilten Gruppe? */
async function inSharedGroup(sheet: GameSheet): Promise<boolean> {
  if (sheet.groupId === null) return false;
  const state = await repositories.syncState().loadGroup(sheet.groupId);
  return state !== null && state.status === 'shared';
}

/** Laufende saveEdit-Aufrufe; solange > 0, wird ein Neuladen nur vorgemerkt (Ruling 17). */
let savesInFlight = 0;
let reloadPending = false;

export const useSheetStore = create<SheetStoreState>((set, get) => {
  /**
   * Zeigt `next` sofort und speichert per saveEdit (Basis = bisher angezeigter Stand, Ruling 16 a).
   * Endet das letzte laufende Speichern, gilt der gespeicherte Stand (enthaelt auch inzwischen
   * empfangene Spiele), danach ein vorgemerktes Neuladen. Scheitert das Speichern, kommt `prev`
   * zurueck (Ruling 16 d).
   */
  async function commitEdit(prev: GameSheet, next: GameSheet): Promise<void> {
    set({ state: asyncData(next) });
    savesInFlight += 1;
    let saved: GameSheet;
    try {
      saved = await repositories.gameSheet().saveEdit(prev, next);
    } catch (e) {
      savesInFlight -= 1;
      if (shows(next)) set({ state: asyncData(prev) });
      runPendingReload();
      throw e;
    }
    savesInFlight -= 1;
    const cur = get().state;
    if (savesInFlight === 0 && cur.status === 'data' && cur.value.id === saved.id) {
      set({ state: asyncData(saved) });
    }
    useSheetListStore.getState().upsertLocal(saved);
    runPendingReload();
  }

  function runPendingReload(): void {
    if (savesInFlight > 0 || !reloadPending) return;
    reloadPending = false;
    const cur = get().state;
    if (cur.status === 'data') void reloadIfOpen([cur.value.id]);
  }

  function shows(sheet: GameSheet): boolean {
    const cur = get().state;
    return cur.status === 'data' && cur.value === sheet;
  }

  return {
    state: asyncLoading,

    async load(sheetId) {
      set({ state: asyncLoading });
      try {
        const sheet = await repositories.gameSheet().load(sheetId);
        if (sheet === null) {
          set({ state: asyncError(new Error(`Spielbogen nicht gefunden: ${sheetId}`)) });
        } else {
          set({ state: asyncData(sheet) });
        }
      } catch (e) {
        set({ state: asyncError(e) });
      }
    },

    async addGame(game) {
      const loaded = get().state;
      if (loaded.status !== 'data') return;
      if (
        loaded.value.groupId !== null &&
        !canAddGame(loaded.value, await inSharedGroup(loaded.value))
      ) {
        throw new SyncLimitError();
      }
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = sheetWithGame(cur.value, game);
      await commitEdit(cur.value, next);
    },

    async updateGame(game) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = replaceSheetGame(cur.value, game);
      await commitEdit(cur.value, next);
    },

    async deleteGame(gameId) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = removeSheetGame(cur.value, gameId);
      await commitEdit(cur.value, next);
    },

    async renameSheet(title) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = copyGameSheet(cur.value, { title });
      await commitEdit(cur.value, next);
    },

    async setPlayedAt(playedAt) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = copyGameSheet(cur.value, { playedAt });
      await commitEdit(cur.value, next);
    },

    async setStackingModeOverride(mode) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = copyGameSheet(cur.value, { stackingModeOverride: mode });
      await commitEdit(cur.value, next);
    },

    async setSpecialPointsOverride(kinds) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = copyGameSheet(cur.value, { specialPointsOverride: kinds });
      await commitEdit(cur.value, next);
    },

    async setGroup(groupId) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      const next = copyGameSheet(cur.value, { groupId });
      await commitEdit(cur.value, next);
    },

    async setSubstitutions(subs) {
      const cur = get().state;
      if (cur.status !== 'data') return;
      if (!isValidSubstitutionList(cur.value.playerIds, subs)) {
        throw new Error('Ungueltige Vertretungen fuer diesen Spielbogen.');
      }
      const next = copyGameSheet(cur.value, { substitutions: subs });
      await commitEdit(cur.value, next);
    },
  };
});

/** Laedt den offenen Bogen neu, wenn ein Abgleich-Durchgang ihn geaendert hat (Ruling 16 b). */
async function reloadIfOpen(sheetIds: readonly string[]): Promise<void> {
  const cur = useSheetStore.getState().state;
  if (cur.status !== 'data' || !sheetIds.includes(cur.value.id)) return;
  if (savesInFlight > 0) {
    reloadPending = true;
    return;
  }
  const fresh = await repositories.gameSheet().load(cur.value.id);
  const now = useSheetStore.getState().state;
  // Inzwischen begonnene Bearbeitung: nach ihrem Ende erneut laden.
  if (savesInFlight > 0) {
    reloadPending = true;
    return;
  }
  if (now.status !== 'data' || now.value !== cur.value) return;
  useSheetStore.setState({
    state:
      fresh === null
        ? asyncError(new Error(`Spielbogen nicht gefunden: ${cur.value.id}`))
        : asyncData(fresh),
  });
}

subscribeSheetsChanged((ids) => {
  void reloadIfOpen(ids);
});
