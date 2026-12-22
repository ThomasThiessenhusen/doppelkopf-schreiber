import {
  GroupType,
  groupTypeFromJson,
  groupTypeToJson,
} from '@/domain/models/groupType';

/**
 * Zugehoerigkeit einer Gruppe zu einer Serie (Klammer ueber mehrere Saisons/Turniere).
 *
 * Eine Serie ist kein eigenes Objekt: Sie besteht, solange mindestens eine Gruppe
 * sie traegt. Der Name steht redundant in jeder Gruppe (siehe `seriesOverview`).
 */
export interface SeriesRef {
  readonly id: string;
  readonly name: string;
}

/**
 * Gruppierung mehrerer Spielbogen zu einer Saison oder einem Turnier.
 *
 * Mitgliedschaft wird ueber `GameSheet.groupId` ausgedrueckt — eine Gruppe
 * speichert selbst keine Spielbogen-IDs. So entstehen keine Konsistenz-
 * Probleme beim Loeschen einzelner Boegen.
 */
export interface SheetGroup {
  readonly id: string;
  readonly name: string;
  readonly type: GroupType;
  /** Serie, zu der die Gruppe gehoert; fehlt = keine. */
  readonly series?: SeriesRef;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  /** Sync-Marker fuer eine spaetere Cloud-Anbindung (analog zu `GameSheet`). */
  readonly dirty: boolean;
}

export interface SheetGroupPatch {
  name?: string;
  type?: GroupType;
  /** Auslassen = unveraendert; `null` = aus der Serie entfernen. */
  series?: SeriesRef | null;
  /** Auslassen = `new Date()` (jetzt). */
  updatedAt?: Date;
  /** Auslassen = `true` (gepatchte Gruppe ist dirty). */
  dirty?: boolean;
}

/**
 * Aktualisiert ausgewaehlte Felder. `updatedAt` wird automatisch auf `new Date()`
 * gesetzt, falls nicht uebergeben; `dirty` defaultet auf `true`.
 */
export function copySheetGroup(g: SheetGroup, patch: SheetGroupPatch): SheetGroup {
  const series = patch.series === undefined ? g.series : patch.series;
  return {
    id: g.id,
    name: patch.name ?? g.name,
    type: patch.type ?? g.type,
    ...(series === undefined || series === null ? {} : { series }),
    createdAt: g.createdAt,
    updatedAt: patch.updatedAt ?? new Date(),
    dirty: patch.dirty ?? true,
  };
}

/** `SeriesRef` -> JSON; `null`, wenn die Gruppe zu keiner Serie gehoert. */
export function seriesRefToJson(s: SeriesRef | undefined): Record<string, unknown> | null {
  return s === undefined ? null : { id: s.id, name: s.name };
}

/**
 * JSON -> `SeriesRef`. Liefert `undefined`, wenn das Feld fehlt (unbekannt),
 * `null` bei ausdruecklich keiner Serie oder unbrauchbarem Wert.
 */
export function seriesRefFromJson(v: unknown): SeriesRef | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
  const rec = v as Record<string, unknown>;
  const id = rec['id'];
  const name = rec['name'];
  if (typeof id !== 'string' || id === '' || typeof name !== 'string') return null;
  return { id, name };
}

export function sheetGroupToJson(g: SheetGroup): Record<string, unknown> {
  return {
    id: g.id,
    name: g.name,
    type: groupTypeToJson(g.type),
    series: seriesRefToJson(g.series),
    createdAt: g.createdAt.toISOString(),
    updatedAt: g.updatedAt.toISOString(),
    dirty: g.dirty,
  };
}

export function sheetGroupFromJson(json: Record<string, unknown>): SheetGroup {
  const id = json['id'];
  const name = json['name'];
  const type = json['type'];
  const createdAt = json['createdAt'];
  const updatedAt = json['updatedAt'];
  if (typeof id !== 'string') throw new Error('SheetGroup.id fehlt oder ist kein String');
  if (typeof name !== 'string') throw new Error('SheetGroup.name fehlt oder ist kein String');
  if (typeof type !== 'string') throw new Error('SheetGroup.type fehlt oder ist kein String');
  if (typeof createdAt !== 'string') throw new Error('SheetGroup.createdAt fehlt');
  if (typeof updatedAt !== 'string') throw new Error('SheetGroup.updatedAt fehlt');
  const series = seriesRefFromJson(json['series']);
  return {
    id,
    name,
    type: groupTypeFromJson(type),
    ...(series === undefined || series === null ? {} : { series }),
    createdAt: new Date(createdAt),
    updatedAt: new Date(updatedAt),
    dirty: json['dirty'] === true,
  };
}
