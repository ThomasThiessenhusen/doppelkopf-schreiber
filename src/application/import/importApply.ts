import { newId } from '@/core/id';
import type { AppSettings } from '@/domain/models/appSettings';
import type { GameSheet } from '@/domain/models/gameSheet';
import { copyGameSheet } from '@/domain/models/gameSheet';
import { copySheetGroup, type SheetGroup } from '@/domain/models/sheetGroup';
import { repositories } from '@/application/stores/repositories';
import type { ImportPlan } from '@/application/import/importDiff';
import type { SyncGroupBackup } from '@/application/export/exportTypes';
import { withGroupLock } from '@/application/sync/groupLock';
import { discardOutbox } from '@/application/sync/syncStore';
import type { PlayerLink } from '@/data/sync/syncState';

export interface ImportResult {
  readonly playersAdded: number;
  readonly playersMerged: number;
  readonly groupsAdded: number;
  readonly groupsReplaced: number;
  readonly groupsCopied: number;
  readonly groupsMerged: number;
  readonly sheetsAdded: number;
  readonly sheetsReplaced: number;
  readonly sheetsCopied: number;
  readonly sheetsSkipped: number;
  /** "Ersetzen" fuer Boegen geteilter Gruppen uebersprungen (Server-Stand gilt, Ruling 16 f). */
  readonly sharedSheetsSkipped: number;
  /**
   * Ungesendete Ausgangseintraege der importierten Sync-Verbindungen, die verworfen wurden
   * (vorab: `countSyncOutboxDiscarded`, damit die UI warnen kann).
   */
  readonly syncOutboxDiscarded: number;
  /** Verbindungen, die nicht uebernommen wurden (Gruppe als Kopie/zusammengefuehrt, schon geteilt unfertig). */
  readonly syncGroupsSkipped: number;
  readonly settingsReplaced: boolean;
}

export interface ApplyOptions {
  /**
   * Bei `plan.settings !== null` muessen die importierten Settings hier
   * mitgegeben werden — die landen sonst nicht im Plan, weil der `Plan`
   * sie nicht traegt. UI ruft das so auf, da sie den Envelope ohnehin
   * in der Hand hat.
   */
  readonly settings?: AppSettings;
  /**
   * Sync-Verbindungen aus einem Backup (`envelope.payload.syncGroups`). Ruling 26: ihre Boegen
   * werden nicht angelegt/ersetzt (Server gilt), der Sync-Stand startet bei 0, der Ausgang entfaellt.
   */
  readonly syncGroups?: readonly SyncGroupBackup[];
}

/**
 * Wie viele Ausgangseintraege verwirft ein Import dieser Verbindungen? (Warnung vor dem Import.)
 * Zaehlt nur Verbindungen, deren Gruppe mit gleicher ID importiert wird (Ruling 28 c): Gruppen der
 * Datei, die lokal schon so existieren oder neu angelegt/ersetzt werden; `plan` begrenzt darauf.
 */
export async function countSyncOutboxDiscarded(
  syncGroups: readonly SyncGroupBackup[],
  plan?: ImportPlan,
): Promise<number> {
  let n = 0;
  for (const sg of syncGroups) {
    if (plan !== undefined && !sameIdTarget(plan, sg.groupId)) continue;
    n += (await repositories.syncState().loadOutbox(sg.groupId)).length;
  }
  return n;
}

/** Bleibt die Gruppe `groupId` der Datei unter derselben ID erhalten? */
function sameIdTarget(plan: ImportPlan, groupId: string): boolean {
  const d = plan.groups.find((x) => x.imported.id === groupId);
  if (d === undefined) return false;
  return ['useLocal', 'addAsNew', 'replaceLocal', 'keepLocal'].includes(d.suggested.kind);
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export async function applyImportPlan(
  plan: ImportPlan,
  options: ApplyOptions = {},
): Promise<ImportResult> {
  const counters: Mutable<ImportResult> = {
    playersAdded: 0,
    playersMerged: 0,
    groupsAdded: 0,
    groupsReplaced: 0,
    groupsCopied: 0,
    groupsMerged: 0,
    sheetsAdded: 0,
    sheetsReplaced: 0,
    sheetsCopied: 0,
    sheetsSkipped: 0,
    sharedSheetsSkipped: 0,
    syncOutboxDiscarded: 0,
    syncGroupsSkipped: 0,
    settingsReplaced: false,
  };

  // 1) Players
  const playerRemap = new Map<string, string>();
  for (const d of plan.players) {
    const action = d.suggested;
    switch (action.kind) {
      case 'useLocal':
        playerRemap.set(d.imported.id, action.localId);
        break;
      case 'mergeInto':
        playerRemap.set(d.imported.id, action.localId);
        counters.playersMerged += 1;
        break;
      case 'addAsNew':
        await repositories.player().save(d.imported);
        playerRemap.set(d.imported.id, d.imported.id);
        counters.playersAdded += 1;
        break;
      case 'skip':
        break;
    }
  }

  // 2) Settings
  if (plan.settings !== null && options.settings !== undefined) {
    if (plan.settings.suggested === 'replace') {
      await repositories.settings().save(options.settings);
      counters.settingsReplaced = true;
    }
  }

  // 3) Groups
  const groupRemap = new Map<string, string>();
  for (const d of plan.groups) {
    const action = d.suggested;
    switch (action.kind) {
      case 'useLocal':
        groupRemap.set(d.imported.id, d.imported.id);
        break;
      case 'addAsNew':
        await repositories.sheetGroup().save(d.imported);
        groupRemap.set(d.imported.id, d.imported.id);
        counters.groupsAdded += 1;
        break;
      case 'replaceLocal':
        await repositories.sheetGroup().save(d.imported);
        groupRemap.set(d.imported.id, d.imported.id);
        counters.groupsReplaced += 1;
        break;
      case 'keepLocal':
        groupRemap.set(d.imported.id, d.imported.id);
        break;
      case 'mergeInto':
        // Gleichnamige lokale Gruppe: nichts speichern, Boegen dorthin umhaengen.
        groupRemap.set(d.imported.id, action.localId);
        counters.groupsMerged += 1;
        break;
      case 'addCopy': {
        const fresh = copyGroupWithNewId(d.imported);
        await repositories.sheetGroup().save(fresh);
        groupRemap.set(d.imported.id, fresh.id);
        counters.groupsCopied += 1;
        break;
      }
      case 'skip':
        break;
    }
  }

  // Ruling 28 (c): Verbindung nur, wenn die Gruppe unter derselben ID erhalten bleibt (nicht bei
  // Kopie/Zusammenfuehren/Ueberspringen); eine unfertig geteilte lokale Gruppe bleibt unberuehrt.
  const syncTargets = new Map<string, SyncGroupBackup>();
  for (const sg of options.syncGroups ?? []) {
    const existing = await repositories.syncState().loadGroup(sg.groupId);
    const unfinished = existing !== null && existing.status === 'shared' && !existing.serverCreated;
    if (groupRemap.get(sg.groupId) === sg.groupId && !unfinished) syncTargets.set(sg.groupId, sg);
    else counters.syncGroupsSkipped += 1;
  }

  // 4) Sheets
  const skippedPlayerIds = new Set(
    plan.players.filter((d) => d.suggested.kind === 'skip').map((d) => d.imported.id),
  );
  for (const d of plan.sheets) {
    const action = d.suggested;
    if (action.kind === 'skip' || action.kind === 'keepLocal' || action.kind === 'useLocal') {
      if (action.kind === 'skip') counters.sheetsSkipped += 1;
      continue;
    }
    const remappedPlayerIds = d.imported.playerIds.map((id) => playerRemap.get(id) ?? id);
    // Vertretungen remappen; Paare mit uebersprungenem Stammspieler entfallen.
    const remappedSubstitutions = d.imported.substitutions
      .filter((sub) => !skippedPlayerIds.has(sub.mainPlayerId))
      .map((sub) => ({
        substituteId: playerRemap.get(sub.substituteId) ?? sub.substituteId,
        mainPlayerId: playerRemap.get(sub.mainPlayerId) ?? sub.mainPlayerId,
      }));
    const remappedGroupId =
      d.imported.groupId === null ? null : (groupRemap.get(d.imported.groupId) ?? null);
    // Ruling 26: Boegen geteilter Gruppen kommen vom Server, nicht aus der Datei.
    if (remappedGroupId !== null && syncTargets.has(remappedGroupId)) {
      counters.sharedSheetsSkipped += 1;
      continue;
    }
    if (action.kind === 'replaceLocal' && (await inSharedGroup(d.imported.id))) {
      counters.sharedSheetsSkipped += 1;
      continue;
    }
    switch (action.kind) {
      case 'addAsNew':
      case 'replaceLocal': {
        const next = copyGameSheet(d.imported, {
          playerIds: remappedPlayerIds,
          groupId: remappedGroupId,
          substitutions: remappedSubstitutions,
          updatedAt: d.imported.updatedAt,
          dirty: false,
        });
        await repositories.gameSheet().save(next);
        if (action.kind === 'addAsNew') counters.sheetsAdded += 1;
        else counters.sheetsReplaced += 1;
        break;
      }
      case 'addCopy': {
        const persisted: GameSheet = {
          ...d.imported,
          id: newId(),
          playerIds: remappedPlayerIds,
          groupId: remappedGroupId,
          substitutions: remappedSubstitutions,
        };
        await repositories.gameSheet().save(persisted);
        counters.sheetsCopied += 1;
        break;
      }
    }
  }

  // 5) Sync-Verbindungen: Stand bei 0, Ausgang verwerfen; der erste Abgleich holt alles vom Server.
  const sync = repositories.syncState();
  for (const [groupId, sg] of syncTargets) {
    await withGroupLock(groupId, async () => {
      counters.syncOutboxDiscarded += await discardOutbox(groupId);
      const existing = await sync.loadGroup(groupId);
      // Ruling 28 (i): eine schon geteilte Zielgruppe behaelt ihren (ggf. neueren) Schluessel.
      const keep = existing !== null && existing.status === 'shared' ? existing : null;
      const links: Record<string, PlayerLink> = {};
      for (const [gid, l] of Object.entries(sg.playerLinks)) {
        if (skippedPlayerIds.has(l.localPlayerId)) continue;
        links[gid] = { ...l, localPlayerId: playerRemap.get(l.localPlayerId) ?? l.localPlayerId };
      }
      await sync.saveGroup({
        groupId,
        groupKey: keep !== null ? keep.groupKey : sg.groupKey,
        adminToken: keep !== null ? keep.adminToken : sg.adminToken,
        lastSeq: 0,
        status: 'shared',
        versions: {},
        playerLinks: links,
        gameOrder: {},
        pausedRecords: [],
        uploadComplete: true,
        pendingKey: keep?.pendingKey ?? null,
        serverCreated: true,
      });
    });
    // Ausserhalb des Locks: startet den ersten Abgleich (syncStore).
    repositories.captureDeps().onQueued(groupId);
  }

  return counters;
}

/** Liegt der lokale Bogen `sheetId` in einer geteilten Gruppe? */
async function inSharedGroup(sheetId: string): Promise<boolean> {
  const local = await repositories.gameSheet().load(sheetId);
  if (local === null || local.groupId === null) return false;
  const state = await repositories.syncState().loadGroup(local.groupId);
  return state !== null && state.status === 'shared';
}

function copyGroupWithNewId(g: SheetGroup): SheetGroup {
  return copySheetGroup({ ...g, id: newId() }, { updatedAt: g.updatedAt, dirty: g.dirty });
}
