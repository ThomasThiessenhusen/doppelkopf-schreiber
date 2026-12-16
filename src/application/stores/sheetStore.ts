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

async function persist(sheet: GameSheet): Promise<void> {
  await repositories.gameSheet().save(sheet);
  useSheetListStore.getState().upsertLocal(sheet);
}

export const useSheetStore = create<SheetStoreState>((set, get) => ({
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
    set({ state: asyncData(next) });
    await persist(next);
  },

  async updateGame(game) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = replaceSheetGame(cur.value, game);
    set({ state: asyncData(next) });
    await persist(next);
  },

  async deleteGame(gameId) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = removeSheetGame(cur.value, gameId);
    set({ state: asyncData(next) });
    await persist(next);
  },

  async renameSheet(title) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = copyGameSheet(cur.value, { title });
    set({ state: asyncData(next) });
    await persist(next);
  },

  async setPlayedAt(playedAt) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = copyGameSheet(cur.value, { playedAt });
    set({ state: asyncData(next) });
    await persist(next);
  },

  async setStackingModeOverride(mode) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = copyGameSheet(cur.value, { stackingModeOverride: mode });
    set({ state: asyncData(next) });
    await persist(next);
  },

  async setSpecialPointsOverride(kinds) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = copyGameSheet(cur.value, { specialPointsOverride: kinds });
    set({ state: asyncData(next) });
    await persist(next);
  },

  async setGroup(groupId) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    const next = copyGameSheet(cur.value, { groupId });
    set({ state: asyncData(next) });
    await persist(next);
  },

  async setSubstitutions(subs) {
    const cur = get().state;
    if (cur.status !== 'data') return;
    if (!isValidSubstitutionList(cur.value.playerIds, subs)) {
      throw new Error('Ungueltige Vertretungen fuer diesen Spielbogen.');
    }
    const next = copyGameSheet(cur.value, { substitutions: subs });
    set({ state: asyncData(next) });
    await persist(next);
  },
}));
