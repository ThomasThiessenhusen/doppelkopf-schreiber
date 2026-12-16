import type { ShareProblem } from '@/application/sync/shareGroup';

type TFunc = (k: string, p?: Record<string, unknown>) => string;

/** Verstaendliche Zeilen (eine je Problem) dafuer, warum eine Gruppe noch nicht geteilt werden kann. */
export function shareProblemsText(problems: readonly ShareProblem[], t: TFunc): string[] {
  return problems.map((p) => {
    switch (p.kind) {
      case 'duplicateNames':
        return t('sync.problemDuplicateNames', { names: p.names.join(', ') });
      case 'tooManySheets':
        return t('sync.problemTooManySheets', { count: p.count });
      case 'sheetTooLong':
        return t('sync.problemSheetTooLong', {
          title: p.title ?? t('sync.problemUntitledSheet'),
          games: p.games,
        });
      case 'tooManyEntries':
        return t('sync.problemTooManyEntries', { count: p.count });
      case 'noDisplayName':
        return t('sync.problemNoDisplayName');
      case 'payloadTooLarge':
        return p.gameId === null
          ? t('sync.problemSheetPayloadTooLarge')
          : t('sync.problemGamePayloadTooLarge');
      case 'unknownPlayer':
        return t('sync.problemUnknownPlayer');
    }
  });
}
