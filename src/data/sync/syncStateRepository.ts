import type { LocalStorage } from '@/data/local/localStorage';
import {
  outboxEntryFromJson,
  outboxEntryToJson,
  sharedGroupStateFromJson,
  sharedGroupStateToJson,
  type OutboxEntry,
  type SharedGroupState,
} from '@/data/sync/syncState';

export interface SyncStateRepository {
  loadGroup(groupId: string): Promise<SharedGroupState | null>;
  loadAllGroups(): Promise<readonly SharedGroupState[]>;
  saveGroup(state: SharedGroupState): Promise<void>;
  deleteGroup(groupId: string): Promise<void>;
  /** Ausgang einer Gruppe, sortiert nach `seqNo`. */
  loadOutbox(groupId: string): Promise<readonly OutboxEntry[]>;
  saveOutboxEntry(entry: OutboxEntry): Promise<void>;
  deleteOutboxEntry(id: string): Promise<void>;
}

/**
 * Persistiert den Sync-Zustand: Collection `sync_groups` (Id = groupId) und
 * `sync_outbox` (Id = clientChangeId).
 */
export function createLocalSyncStateRepository(storage: LocalStorage): SyncStateRepository {
  const GROUPS = 'sync_groups';
  const OUTBOX = 'sync_outbox';

  return {
    async loadGroup(groupId) {
      const raw = await storage.readOne(GROUPS, groupId);
      return raw === null ? null : sharedGroupStateFromJson(raw);
    },
    async loadAllGroups() {
      return (await storage.readAll(GROUPS)).map(sharedGroupStateFromJson);
    },
    async saveGroup(state) {
      await storage.write(GROUPS, state.groupId, sharedGroupStateToJson(state));
    },
    async deleteGroup(groupId) {
      await storage.delete(GROUPS, groupId);
    },
    async loadOutbox(groupId) {
      const all = (await storage.readAll(OUTBOX)).map(outboxEntryFromJson);
      return all.filter((e) => e.groupId === groupId).sort((a, b) => a.seqNo - b.seqNo);
    },
    async saveOutboxEntry(entry) {
      await storage.write(OUTBOX, entry.id, outboxEntryToJson(entry));
    },
    async deleteOutboxEntry(id) {
      await storage.delete(OUTBOX, id);
    },
  };
}
