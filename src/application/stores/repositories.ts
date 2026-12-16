import { createStorage } from '@/data/local/createStorage';
import type { LocalStorage } from '@/data/local/localStorage';
import {
  createLocalGameSheetRepository,
  type GameSheetRepository,
} from '@/data/repositories/gameSheetRepository';
import {
  createLocalPlayerRepository,
  type PlayerRepository,
} from '@/data/repositories/playerRepository';
import {
  createLocalSettingsRepository,
  type SettingsRepository,
} from '@/data/repositories/settingsRepository';
import {
  createLocalSyncStateRepository,
  type SyncStateRepository,
} from '@/data/sync/syncStateRepository';
import {
  createLocalSheetGroupRepository,
  type SheetGroupRepository,
} from '@/data/repositories/sheetGroupRepository';

/**
 * Repository-Singletons. Stores rufen `repositories.xyz()` auf, statt eine
 * Instanz zu halten — so kann der Setup zentral ausgetauscht werden (z. B.
 * fuer In-Memory-Storage-Probe-Skripte).
 */
const _initialStorage: LocalStorage = createStorage();

let _storage: LocalStorage = _initialStorage;
let _gameSheet: GameSheetRepository = createLocalGameSheetRepository(_initialStorage);
let _player: PlayerRepository = createLocalPlayerRepository(_initialStorage);
let _settings: SettingsRepository = createLocalSettingsRepository(_initialStorage);
let _sheetGroup: SheetGroupRepository = createLocalSheetGroupRepository(_initialStorage);
let _syncState: SyncStateRepository = createLocalSyncStateRepository(_initialStorage);

export const repositories = {
  gameSheet: (): GameSheetRepository => _gameSheet,
  player: (): PlayerRepository => _player,
  settings: (): SettingsRepository => _settings,
  sheetGroup: (): SheetGroupRepository => _sheetGroup,
  /** Inneres Repository ohne Aenderungserfassung (Abgleich schreibt nur hierueber). */
  rawGameSheet: (): GameSheetRepository => _gameSheet,
  /** Inneres Repository ohne Aenderungserfassung (Abgleich schreibt nur hierueber). */
  rawSheetGroup: (): SheetGroupRepository => _sheetGroup,
  syncState: (): SyncStateRepository => _syncState,
  storage: (): LocalStorage => _storage,
};

/**
 * Test-/Probe-Override: ersetzt die Repository-Instanzen. Nur fuer Tests
 * und manuelle Probe-Skripte — App-Code ruft dies nicht auf.
 */
export function _overrideRepositoriesForTest(
  overrides: Partial<{
    gameSheet: GameSheetRepository;
    player: PlayerRepository;
    settings: SettingsRepository;
    sheetGroup: SheetGroupRepository;
    syncState: SyncStateRepository;
    storage: LocalStorage;
  }>,
): void {
  if (overrides.gameSheet) _gameSheet = overrides.gameSheet;
  if (overrides.player) _player = overrides.player;
  if (overrides.settings) _settings = overrides.settings;
  if (overrides.sheetGroup) _sheetGroup = overrides.sheetGroup;
  if (overrides.syncState) _syncState = overrides.syncState;
  if (overrides.storage) _storage = overrides.storage;
}
