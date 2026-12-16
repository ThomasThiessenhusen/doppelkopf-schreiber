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
import {
  wrapGameSheetRepository,
  wrapSheetGroupRepository,
  type CaptureDeps,
} from '@/application/sync/syncingRepositories';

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
let _onQueued: (groupId: string) => void = () => {};

/** Abhaengigkeiten der Aenderungserfassung (lesen immer die aktuellen Instanzen). */
const _captureDeps: CaptureDeps = {
  get syncState() {
    return _syncState;
  },
  get player() {
    return _player;
  },
  // Leer: der Abgleich setzt beim Senden den aktuellen Geraetenamen ein.
  deviceName: () => '',
  onQueued: (groupId) => _onQueued(groupId),
};

let _syncingGameSheet: GameSheetRepository = wrapGameSheetRepository(_gameSheet, _captureDeps);
let _syncingSheetGroup: SheetGroupRepository = wrapSheetGroupRepository(_sheetGroup, _captureDeps);

/** Der syncStore meldet sich hier an: nach jeder erfassten Aenderung ein Abgleich-Durchgang. */
export function setSyncQueuedListener(fn: (groupId: string) => void): void {
  _onQueued = fn;
}

export const repositories = {
  /** Mit Aenderungserfassung fuer geteilte Gruppen (nur App-Code). */
  gameSheet: (): GameSheetRepository => _syncingGameSheet,
  player: (): PlayerRepository => _player,
  settings: (): SettingsRepository => _settings,
  /** Mit Aenderungserfassung fuer geteilte Gruppen (nur App-Code). */
  sheetGroup: (): SheetGroupRepository => _syncingSheetGroup,
  /** Inneres Repository ohne Aenderungserfassung (Abgleich schreibt nur hierueber). */
  rawGameSheet: (): GameSheetRepository => _gameSheet,
  /** Inneres Repository ohne Aenderungserfassung (Abgleich schreibt nur hierueber). */
  rawSheetGroup: (): SheetGroupRepository => _sheetGroup,
  syncState: (): SyncStateRepository => _syncState,
  storage: (): LocalStorage => _storage,
  captureDeps: (): CaptureDeps => _captureDeps,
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
  if (overrides.gameSheet) {
    _gameSheet = overrides.gameSheet;
    _syncingGameSheet = wrapGameSheetRepository(_gameSheet, _captureDeps);
  }
  if (overrides.player) _player = overrides.player;
  if (overrides.settings) _settings = overrides.settings;
  if (overrides.sheetGroup) {
    _sheetGroup = overrides.sheetGroup;
    _syncingSheetGroup = wrapSheetGroupRepository(_sheetGroup, _captureDeps);
  }
  if (overrides.syncState) _syncState = overrides.syncState;
  if (overrides.storage) _storage = overrides.storage;
}
