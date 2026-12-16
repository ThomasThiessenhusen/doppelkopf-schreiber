import { nameKey } from '@/application/sync/syncingRepositories';
import type { PlayerLink } from '@/data/sync/syncState';
import { playerDisplayName, type Player } from '@/domain/models/player';

/** Ein Gruppen-Spieler des doppelten Namens mit seinem lokalen Spieler. */
export interface DuplicateOption {
  readonly groupPlayerId: string;
  readonly localPlayerId: string;
  readonly localName: string;
}

/** Zwei aktive Gruppen-Spieler gleichen Namens (Vergleich trim + Kleinschreibung). */
export interface DuplicateChoice {
  readonly groupId: string;
  /** Gruppenname (Schreibweise des ersten). */
  readonly name: string;
  /** `${groupId}:${erste}:${zweite}` zum Zurueckstellen. */
  readonly key: string;
  /**
   * true: beide gehoeren zum selben lokalen Spieler, Zusammenfuehren aendert lokal nichts.
   * false: der Nutzer muss waehlen, welcher lokale Spieler bleibt bzw. umbenannt wird.
   */
  readonly sameLocal: boolean;
  readonly options: readonly [DuplicateOption, DuplicateOption];
}

/** Erstes nicht zurueckgestelltes Paar gleichnamiger Gruppen-Spieler; Aliase zaehlen nicht. */
export function duplicateChoice(
  groupId: string,
  links: Readonly<Record<string, PlayerLink>>,
  players: readonly Player[],
  skipped: ReadonlySet<string>,
): DuplicateChoice | null {
  const option = (id: string): DuplicateOption => {
    const localPlayerId = links[id]!.localPlayerId;
    const p = players.find((x) => x.id === localPlayerId);
    return { groupPlayerId: id, localPlayerId, localName: p === undefined ? '?' : playerDisplayName(p) };
  };
  const seen = new Map<string, string[]>();
  for (const [id, link] of Object.entries(links)) {
    if (link.aliasOf !== undefined) continue;
    const k = nameKey(link.groupName);
    const before = seen.get(k) ?? [];
    for (const prev of before) {
      const key = `${groupId}:${prev}:${id}`;
      if (skipped.has(key)) continue;
      const a = option(prev);
      const b = option(id);
      return {
        groupId,
        name: links[prev]!.groupName,
        key,
        sameLocal: a.localPlayerId === b.localPlayerId,
        options: [a, b],
      };
    }
    seen.set(k, [...before, id]);
  }
  return null;
}
