import { create } from 'zustand';

import { newId } from '@/core/id';
import { copyGameSheet } from '@/domain/models/gameSheet';
import { type GroupType } from '@/domain/models/groupType';
import {
  copySheetGroup,
  type SeriesRef,
  type SheetGroup,
} from '@/domain/models/sheetGroup';
import { repositories } from '@/application/stores/repositories';
import { useSheetListStore } from '@/application/stores/sheetListStore';
import { useSyncStore } from '@/application/sync/syncStore';

export interface SheetGroupListState {
  loading: boolean;
  groups: readonly SheetGroup[];
  error: Error | null;
  refresh: () => Promise<void>;
  create: (input: { name: string; type: GroupType; series?: SeriesRef }) => Promise<SheetGroup>;
  rename: (id: string, newName: string) => Promise<void>;
  setType: (id: string, newType: GroupType) => Promise<void>;
  /** Ordnet die Gruppe einer Serie zu (`null` = aus der Serie entfernen). */
  setSeries: (id: string, series: SeriesRef | null) => Promise<void>;
  /** Benennt die Serie in allen lokalen Gruppen um. */
  renameSeries: (seriesId: string, newName: string) => Promise<void>;
  /** Entfernt die Serie aus allen lokalen Gruppen; Gruppen und Boegen bleiben. */
  dissolveSeries: (seriesId: string) => Promise<void>;
  /**
   * Loescht die Gruppe und entkoppelt alle zugeordneten Spielboegen
   * (setzt deren `groupId` auf null). Die Spielboegen bleiben erhalten.
   */
  deleteWithSheetsDecoupled: (id: string) => Promise<void>;
  /** Loescht die Gruppe samt allen zugeordneten Spielboegen. */
  deleteWithSheetsCascaded: (id: string) => Promise<void>;
}

export const useSheetGroupListStore = create<SheetGroupListState>((set, get) => ({
  loading: true,
  groups: [],
  error: null,

  async refresh() {
    set({ loading: true, error: null });
    try {
      const groups = await repositories.sheetGroup().loadAll();
      set({ loading: false, groups, error: null });
    } catch (e) {
      set({
        loading: false,
        error: e instanceof Error ? e : new Error(String(e)),
      });
    }
  },

  async create(input) {
    const now = new Date();
    const group: SheetGroup = {
      id: newId(),
      name: input.name,
      type: input.type,
      ...(input.series === undefined ? {} : { series: input.series }),
      createdAt: now,
      updatedAt: now,
      dirty: true,
    };
    await repositories.sheetGroup().save(group);
    set({ groups: [group, ...get().groups] });
    return group;
  },

  async rename(id, newName) {
    const group = get().groups.find((g) => g.id === id);
    if (group === undefined) return;
    const updated = copySheetGroup(group, { name: newName });
    await repositories.sheetGroup().save(updated);
    set({
      groups: get().groups.map((g) => (g.id === id ? updated : g)),
    });
  },

  async setType(id, newType) {
    const group = get().groups.find((g) => g.id === id);
    if (group === undefined) return;
    const updated = copySheetGroup(group, { type: newType });
    await repositories.sheetGroup().save(updated);
    set({
      groups: get().groups.map((g) => (g.id === id ? updated : g)),
    });
  },

  async setSeries(id, series) {
    const group = get().groups.find((g) => g.id === id);
    if (group === undefined) return;
    const updated = copySheetGroup(group, { series });
    await repositories.sheetGroup().save(updated);
    set({
      groups: get().groups.map((g) => (g.id === id ? updated : g)),
    });
  },

  async renameSeries(seriesId, newName) {
    await updateSeriesMembers(seriesId, (g) =>
      copySheetGroup(g, { series: { id: seriesId, name: newName } }),
    );
  },

  async dissolveSeries(seriesId) {
    await updateSeriesMembers(seriesId, (g) => copySheetGroup(g, { series: null }));
  },

  async deleteWithSheetsDecoupled(id) {
    // Lokal abkoppeln: nichts davon wird gesendet.
    await useSyncStore.getState().detachLocal(id);
    const allSheets = await repositories.gameSheet().loadAll();
    const sheetListStore = useSheetListStore.getState();
    for (const sheet of allSheets) {
      if (sheet.groupId === id) {
        const updated = copyGameSheet(sheet, { groupId: null });
        await repositories.gameSheet().save(updated);
        sheetListStore.upsertLocal(updated);
      }
    }
    await repositories.sheetGroup().delete(id);
    set({ groups: get().groups.filter((g) => g.id !== id) });
  },

  async deleteWithSheetsCascaded(id) {
    await useSyncStore.getState().detachLocal(id);
    const allSheets = await repositories.gameSheet().loadAll();
    for (const sheet of allSheets) {
      if (sheet.groupId === id) {
        await repositories.gameSheet().delete(sheet.id);
      }
    }
    await useSheetListStore.getState().refresh();
    await repositories.sheetGroup().delete(id);
    set({ groups: get().groups.filter((g) => g.id !== id) });
  },
}));

/** Speichert jede lokale Gruppe der Serie mit `change` (geteilte Gruppen gehen in den Sync). */
async function updateSeriesMembers(
  seriesId: string,
  change: (g: SheetGroup) => SheetGroup,
): Promise<void> {
  const { groups } = useSheetGroupListStore.getState();
  const updated = new Map<string, SheetGroup>();
  for (const g of groups) {
    if (g.series?.id !== seriesId) continue;
    const next = change(g);
    await repositories.sheetGroup().save(next);
    updated.set(g.id, next);
  }
  useSheetGroupListStore.setState({
    groups: useSheetGroupListStore.getState().groups.map((g) => updated.get(g.id) ?? g),
  });
}
