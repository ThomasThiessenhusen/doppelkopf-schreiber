/**
 * @jest-environment jsdom
 */
import { readJoinKeyFromHash as readNative } from '@/presentation/web/joinFromHash';
import { readJoinKeyFromHash } from '@/presentation/web/joinFromHash.web';

const KEY = '0123456789abcdef0123456789abcdef';

describe('joinFromHash', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  test('readJoinKeyFromHash liest den Schluessel und entfernt das Fragment', () => {
    window.history.replaceState(null, '', `/app?x=1#join=${KEY}`);
    expect(readJoinKeyFromHash()).toBe(KEY);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe('/app?x=1');
    expect(readJoinKeyFromHash()).toBeNull();
  });

  test('readJoinKeyFromHash ignoriert fremde Fragmente und ungueltige Schluessel', () => {
    window.history.replaceState(null, '', '/#other');
    expect(readJoinKeyFromHash()).toBeNull();
    expect(window.location.hash).toBe('#other');
    window.history.replaceState(null, '', '/#join=zzz');
    expect(readJoinKeyFromHash()).toBeNull();
  });

  test('die native Fassung liefert null', () => {
    expect(readNative()).toBeNull();
  });
});
