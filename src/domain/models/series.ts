import type { SeriesRef, SheetGroup } from '@/domain/models/sheetGroup';

/** Eine Serie, wie sie sich aus den lokalen Gruppen ergibt. */
export interface SeriesInfo {
  readonly id: string;
  /** Name aus der zuletzt geaenderten Gruppe der Serie (Namen koennen kurz abweichen). */
  readonly name: string;
  /** Gruppen der Serie, aelteste zuerst (`createdAt`). */
  readonly groups: readonly SheetGroup[];
}

/**
 * Leitet die Serien aus den Gruppen ab. Eine Serie besteht, solange mindestens
 * eine Gruppe sie traegt. Ergebnis alphabetisch nach Name.
 */
export function seriesOverview(groups: readonly SheetGroup[]): SeriesInfo[] {
  const byId = new Map<string, SheetGroup[]>();
  for (const g of groups) {
    if (g.series === undefined) continue;
    const list = byId.get(g.series.id);
    if (list === undefined) byId.set(g.series.id, [g]);
    else list.push(g);
  }
  const out: SeriesInfo[] = [];
  for (const [id, members] of byId) {
    const latest = members.reduce((a, b) => (b.updatedAt.getTime() > a.updatedAt.getTime() ? b : a));
    out.push({
      id,
      name: latest.series?.name ?? '',
      groups: [...members].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Serie mit der ID oder `null`. */
export function findSeries(groups: readonly SheetGroup[], seriesId: string): SeriesInfo | null {
  return seriesOverview(groups).find((s) => s.id === seriesId) ?? null;
}

/** Referenz fuer eine Serie (aufgeloester Name), z. B. zum Zuordnen einer weiteren Gruppe. */
export function seriesRef(info: SeriesInfo): SeriesRef {
  return { id: info.id, name: info.name };
}
