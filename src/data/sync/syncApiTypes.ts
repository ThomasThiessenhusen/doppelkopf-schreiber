/**
 * Vertrag der Sync-API v1 (Server: server/public/api/v1/index.php).
 * Spec: docs/superpowers/specs/2026-12-10-gruppen-sync-design.md
 */

export type SyncKind = 'group' | 'sheet' | 'game' | 'player';

/** Eine Aenderung, die ein Geraet an den Server schickt. `baseVersion` 0 = neue Entitaet. */
export interface ChangeInput {
  clientChangeId: string;
  kind: SyncKind;
  entityId: string;
  sheetId: string | null;
  baseVersion: number;
  expectedGameNumber: number | null;
  forceAppend: boolean;
  deleted: boolean;
  payload: unknown;
  deviceName: string;
}

/** Eine vom Server angenommene Aenderung, in Server-Reihenfolge (`seq`). */
export interface ChangeRecord {
  seq: number;
  kind: SyncKind;
  entityId: string;
  sheetId: string | null;
  version: number;
  deleted: boolean;
  payload: unknown;
  deviceName: string;
  at: string;
}

export type ChangeStatus = 'applied' | 'duplicate' | 'number_taken' | 'version_conflict';

export interface ChangeResult {
  clientChangeId: string;
  status: ChangeStatus;
  seq: number | null;
  version: number | null;
  currentGameNumber: number | null;
}

export interface CreateGroupRequest {
  name: string;
  deviceName: string;
  initial: ChangeInput[];
}

export interface CreateGroupResponse {
  groupKey: string;
  adminToken: string;
  seq: number;
}

export interface PullResponse {
  seq: number;
  changes: ChangeRecord[];
}

export interface PushResponse {
  seq: number;
  results: ChangeResult[];
}

export interface ApiError {
  error: string;
}
