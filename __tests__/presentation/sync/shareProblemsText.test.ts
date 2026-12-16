import type { ShareProblem } from '@/application/sync/shareGroup';
import { de } from '@/presentation/i18n/locales/de';
import { shareProblemsText } from '@/presentation/screens/sync/shareProblemsText';

/** Minimaler t-Ersatz: sucht den Key in den de-Texten und setzt {{platzhalter}} ein. */
function t(key: string, params?: Record<string, unknown>): string {
  let node: unknown = de;
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  if (typeof node !== 'string') throw new Error(`Text fehlt: ${key}`);
  return node.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ''));
}

describe('shareProblemsText', () => {
  test('shareProblemsText nennt doppelte Namen und zu lange Boegen', () => {
    const problems: ShareProblem[] = [
      { kind: 'duplicateNames', names: ['Anna', 'anna'] },
      { kind: 'sheetTooLong', sheetId: 's1', title: 'Freitag', games: 120 },
      { kind: 'sheetTooLong', sheetId: 's2', title: null, games: 101 },
    ];
    const lines = shareProblemsText(problems, t);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Anna, anna');
    expect(lines[1]).toContain('Freitag');
    expect(lines[1]).toContain('120');
    expect(lines[2]).toContain('101');
  });

  test('nennt Anzeigename, zu viele Boegen und Eintraege, Payload- und Spielerprobleme', () => {
    const lines = shareProblemsText(
      [
        { kind: 'noDisplayName' },
        { kind: 'tooManySheets', count: 51 },
        { kind: 'tooManyEntries', count: 6100 },
        { kind: 'payloadTooLarge', sheetId: 's1', gameId: 'g1' },
        { kind: 'payloadTooLarge', sheetId: 's1', gameId: null },
        { kind: 'unknownPlayer', sheetId: 's1', gameId: 'g1' },
      ],
      t,
    );
    expect(lines).toHaveLength(6);
    expect(lines[0]).toContain('Name');
    expect(lines[1]).toContain('51');
    expect(lines[2]).toContain('6100');
    for (const l of lines) expect(l).not.toMatch(/\{\{/);
  });
});
