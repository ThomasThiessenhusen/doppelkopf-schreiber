import { createInMemoryStorage } from '../data/_inMemoryStorage';
import { useSettingsStore } from '@/application/stores/settingsStore';
import { _overrideRepositoriesForTest } from '@/application/stores/repositories';
import { createLocalSettingsRepository } from '@/data/repositories/settingsRepository';

describe('settingsStore.setDisplayName', () => {
  let repo: ReturnType<typeof createLocalSettingsRepository>;

  beforeEach(async () => {
    repo = createLocalSettingsRepository(createInMemoryStorage());
    _overrideRepositoriesForTest({ settings: repo });
    await useSettingsStore.getState().load();
  });

  test('trimmt den Namen', async () => {
    await useSettingsStore.getState().setDisplayName('  Anna ');
    expect((await repo.load()).displayName).toBe('Anna');
  });

  test('leerer Name wird null', async () => {
    await useSettingsStore.getState().setDisplayName('Anna');
    await useSettingsStore.getState().setDisplayName('   ');
    expect((await repo.load()).displayName).toBeNull();
    await useSettingsStore.getState().setDisplayName(null);
    expect((await repo.load()).displayName).toBeNull();
  });

  test('begrenzt auf 40 Zeichen', async () => {
    await useSettingsStore.getState().setDisplayName('x'.repeat(60));
    expect((await repo.load()).displayName).toBe('x'.repeat(40));
  });
});
