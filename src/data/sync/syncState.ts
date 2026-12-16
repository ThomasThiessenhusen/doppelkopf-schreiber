import type { ChangeInput, ChangeRecord, SyncKind } from '@/data/sync/syncApiTypes';

/** Schluessel einer synchronisierten Entitaet: `<kind>:<entityId>`. */
export type EntityKey = `${SyncKind}:${string}`;

/** Verknuepfung eines Gruppen-Spielers (Server-Id) mit einem lokalen Spieler. */
export interface PlayerLink {
  localPlayerId: string;
  groupName: string;
  /**
   * Gesetzt bei einer im Server entfernten (zusammengefuehrten) ID: bleibende Gruppen-Spieler-ID.
   * Aliase dienen nur dem Empfang alter Eintraege; gesendet wird immer die bleibende ID.
   */
  aliasOf?: string;
}

export type GroupSyncStatus = 'shared' | 'unshared';

/** Lokaler Sync-Zustand einer geteilten Gruppe. */
export interface SharedGroupState {
  groupId: string;
  groupKey: string;
  adminToken: string | null;
  lastSeq: number;
  status: GroupSyncStatus;
  versions: Record<EntityKey, number>;
  /** Schluessel = Gruppen-Spieler-ID. */
  playerLinks: Record<string, PlayerLink>;
  /** sheetId -> Server-Reihenfolge der nicht geloeschten Spiel-IDs. */
  gameOrder: Record<string, string[]>;
  /** Empfangene, noch nicht anwendbare Aenderungen (offene Spieler-Entscheidung). */
  pausedRecords: ChangeRecord[];
  uploadComplete: boolean;
  /** Neuer Schluessel waehrend einer Schluesselerneuerung. */
  pendingKey: string | null;
  /**
   * false, solange das Teilen die Gruppe noch nicht sicher auf dem Server angelegt hat (Ruling 18);
   * der Abgleich ueberspringt die Gruppe dann, das Teilen setzt fort. Fehlt im JSON -> true.
   */
  serverCreated: boolean;
}

export type Decision =
  | { kind: 'numberTaken'; currentGameNumber: number; byDevice: string | null }
  | { kind: 'versionConflict'; serverVersion: number }
  /** Server hat den Eintrag abgelehnt (400/413 mit index); nur Verwerfen moeglich. */
  | { kind: 'rejected'; error: string };

/** Eintrag im Ausgang: noch nicht vom Server bestaetigte lokale Aenderung. */
export interface OutboxEntry {
  /** = `change.clientChangeId`. */
  id: string;
  groupId: string;
  /** Lokale Eingabereihenfolge. */
  seqNo: number;
  change: ChangeInput;
  decision: Decision | null;
  /**
   * Id des vorherigen eigenen Ausgangseintrags derselben Entitaet (`kind:entityId`), der beim
   * Erfassen noch im Ausgang lag; `baseVersion` ist dann bis zur Bestaetigung nur Platzhalter.
   */
  chainedTo: string | null;
}

export function sharedGroupStateToJson(s: SharedGroupState): Record<string, unknown> {
  return {
    groupId: s.groupId,
    groupKey: s.groupKey,
    adminToken: s.adminToken,
    lastSeq: s.lastSeq,
    status: s.status,
    versions: s.versions,
    playerLinks: s.playerLinks,
    gameOrder: s.gameOrder,
    pausedRecords: s.pausedRecords,
    uploadComplete: s.uploadComplete,
    pendingKey: s.pendingKey,
    serverCreated: s.serverCreated,
  };
}

export function sharedGroupStateFromJson(json: Record<string, unknown>): SharedGroupState {
  return {
    groupId: json['groupId'] as string,
    groupKey: json['groupKey'] as string,
    adminToken: (json['adminToken'] as string | null | undefined) ?? null,
    lastSeq: typeof json['lastSeq'] === 'number' ? json['lastSeq'] : 0,
    status: json['status'] === 'unshared' ? 'unshared' : 'shared',
    versions: (json['versions'] as Record<EntityKey, number> | undefined) ?? {},
    playerLinks: (json['playerLinks'] as Record<string, PlayerLink> | undefined) ?? {},
    gameOrder: (json['gameOrder'] as Record<string, string[]> | undefined) ?? {},
    pausedRecords: (json['pausedRecords'] as ChangeRecord[] | undefined) ?? [],
    uploadComplete: json['uploadComplete'] === true,
    pendingKey: (json['pendingKey'] as string | null | undefined) ?? null,
    serverCreated: json['serverCreated'] !== false,
  };
}

export function outboxEntryToJson(e: OutboxEntry): Record<string, unknown> {
  return {
    id: e.id,
    groupId: e.groupId,
    seqNo: e.seqNo,
    change: e.change,
    decision: e.decision,
    chainedTo: e.chainedTo,
  };
}

export function outboxEntryFromJson(json: Record<string, unknown>): OutboxEntry {
  return {
    id: json['id'] as string,
    groupId: json['groupId'] as string,
    seqNo: json['seqNo'] as number,
    change: json['change'] as ChangeInput,
    decision: (json['decision'] as Decision | null | undefined) ?? null,
    chainedTo: (json['chainedTo'] as string | null | undefined) ?? null,
  };
}
