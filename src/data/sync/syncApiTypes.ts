/**
 * Vertrag der Sync-API v1 (Server: server/public/api/v1/index.php).
 * Spec: docs/superpowers/specs/2026-12-10-gruppen-sync-design.md
 */

export type SyncKind = 'group' | 'sheet' | 'game' | 'player';

/**
 * Eine Aenderung, die ein Geraet an den Server schickt. `baseVersion` 0 = neue Entitaet.
 * `payload` ist ein JSON-Objekt (hoechstens 16 KB) oder null und kommt beim Lesen exakt so zurueck.
 * Nach `number_taken` mit einer NEUEN `clientChangeId` erneut senden: dieselbe Id liefert immer
 * wieder das gespeicherte Ergebnis.
 */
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

/**
 * Schluessel und Admin-Token erzeugt der Client (je 16 Zufallsbytes als 32 Hex-Zeichen, verschieden).
 * So ist Anlegen wiederholbar: gleiches Paar = gleiche Antwort; vergebener Schluessel mit anderem
 * Token = 409 `key_taken`.
 */
export interface CreateGroupRequest {
  groupKey: string;
  adminToken: string;
  name: string;
  deviceName: string;
  initial: ChangeInput[];
}

export interface CreateGroupResponse {
  groupKey: string;
  adminToken: string;
  seq: number;
}

/** POST /groups/{key}/rotate mit Header X-Admin-Token. Wiederholung mit demselben neuen Schluessel = 200. */
export interface RotateRequest {
  groupKey: string;
}

export interface RotateResponse {
  groupKey: string;
}

/**
 * GET /groups/{key}/changes?after=N[&limit=L] (L 1..500, Standard 500).
 * `seq` ist die seq der letzten gelieferten Aenderung, wenn `hasMore`; sonst der aktuelle Stand der Gruppe.
 * Mit `hasMore` sofort mit `after=seq` weiterlesen.
 */
export interface PullResponse {
  seq: number;
  changes: ChangeRecord[];
  hasMore: boolean;
}

export interface PushResponse {
  seq: number;
  results: ChangeResult[];
}

export interface ApiError {
  error: string;
}
