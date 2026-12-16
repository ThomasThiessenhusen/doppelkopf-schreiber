import type { Notice } from '@/application/sync/applyRemote';
import { NameTakenError, StaleSheetError, SyncLimitError } from '@/application/sync/syncingRepositories';
import { PayloadTooLargeError } from '@/application/sync/payloads';
import type { ChangeInput } from '@/data/sync/syncApiTypes';
import type { Decision, OutboxEntry } from '@/data/sync/syncState';
import { de } from '@/presentation/i18n/locales/de';
import {
  isStaleResolveError,
  noticeText,
  numberTakenText,
  rejectedText,
  saveErrorText,
  syncStatusText,
} from '@/presentation/screens/sync/decisionText';

/** Minimaler t-Ersatz: sucht den Key in den de-Texten und setzt {{platzhalter}} ein. */
function t(key: string, params?: Record<string, unknown>): string {
  let node: unknown = de;
  for (const part of key.split('.')) node = (node as Record<string, unknown>)[part];
  if (typeof node !== 'string') throw new Error(`Text fehlt: ${key}`);
  return node.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(params?.[name] ?? ''));
}

function entry(change: Partial<ChangeInput>, decision: Decision | null): OutboxEntry {
  return {
    id: 'c1',
    groupId: 'g1',
    seqNo: 1,
    chainedTo: null,
    decision,
    change: {
      clientChangeId: 'c1',
      kind: 'game',
      entityId: 'game1',
      sheetId: 's1',
      baseVersion: 0,
      expectedGameNumber: 7,
      forceAppend: false,
      deleted: false,
      payload: {},
      deviceName: 'Ich',
      ...change,
    },
  };
}

describe('numberTakenText', () => {
  test('numberTakenText nennt Geraetenamen und neue Nummer', () => {
    const e = entry({}, { kind: 'numberTaken', currentGameNumber: 8, byDevice: 'Anna' });
    expect(numberTakenText(e, null, t)).toBe(
      'Spiel 7 wurde gerade von Anna eingetragen. Als Spiel 8 hinzufügen?',
    );
  });

  test('numberTakenText ohne Geraetenamen bleibt neutral', () => {
    const e = entry({}, { kind: 'numberTaken', currentGameNumber: 8, byDevice: null });
    const text = numberTakenText(e, null, t);
    expect(text).toContain('Spiel 7');
    expect(text).toContain('Spiel 8');
    expect(text).not.toContain('null');
  });

  test('numberTakenText bei 5 Spielern nennt den neuen Aussetzer', () => {
    const e = entry({}, { kind: 'numberTaken', currentGameNumber: 8, byDevice: 'Anna' });
    const text = numberTakenText(e, 'Bernd', t);
    expect(text).toContain('Als Spiel 8 hinzufügen?');
    expect(text).toContain('Bernd');
    expect(text).toContain('aussetzen');
  });
});

describe('rejectedText', () => {
  test('neuer Bogen: Hinweis, dass die lokale Kopie bleibt', () => {
    const e = entry(
      { kind: 'sheet', entityId: 's1', expectedGameNumber: null },
      { kind: 'rejected', error: 'limit_exceeded' },
    );
    const text = rejectedText(e, t);
    expect(text).toContain('limit_exceeded');
    expect(text).toContain(t('sync.rejectedSheetKept'));
  });

  test('neues Spiel: Hinweis, dass es auch hier entfernt wird', () => {
    const e = entry({}, { kind: 'rejected', error: 'bad' });
    expect(rejectedText(e, t)).toContain(t('sync.rejectedGameRemoved'));
  });
});

describe('saveErrorText', () => {
  test('bekannte Fehler bekommen eigene Texte', () => {
    expect(saveErrorText(new NameTakenError('Anna'), t)).toContain('Anna');
    expect(saveErrorText(new SyncLimitError(), t)).toBe(t('sync.errSyncLimit'));
    expect(saveErrorText(new PayloadTooLargeError(20000), t)).toBe(t('sync.errPayloadTooLarge'));
    expect(saveErrorText(new StaleSheetError(), t)).toBe(t('sync.errStaleSheet'));
    expect(saveErrorText(new Error('kaputt'), t)).toContain('kaputt');
  });
});

describe('noticeText', () => {
  test('jede Notice-Art hat einen Text mit dem Inhalt', () => {
    const kinds: Notice['kind'][] = [
      'groupRenamed',
      'playerRenamedInGroup',
      'unknownPlayerCreated',
      'placeholderNameTaken',
      'recordSkipped',
      'changeRejected',
      'syncError',
      'localCopyKept',
    ];
    for (const kind of kinds) expect(noticeText({ kind, text: 'XYZ' }, t)).toContain('XYZ');
  });
});

describe('isStaleResolveError', () => {
  test('erkennt "nicht gefunden" und bereits geklaerte Eintraege', () => {
    expect(isStaleResolveError(new Error('Ausgangseintrag c1 nicht gefunden'))).toBe(true);
    expect(isStaleResolveError(new Error('keine offene Spielnummer-Frage'))).toBe(true);
    expect(isStaleResolveError(new Error('kein offener Versionskonflikt'))).toBe(true);
    expect(isStaleResolveError(new Error('kein abgelehnter Eintrag'))).toBe(true);
    expect(isStaleResolveError(new Error('Speicher voll'))).toBe(false);
  });
});

describe('syncStatusText', () => {
  const at = new Date(2026, 11, 16, 14, 5);
  test('synchron, nicht synchron seit, nicht mehr geteilt, wird geteilt', () => {
    expect(syncStatusText('idle', at, t)).toBe(t('sync.sheetInSync'));
    expect(syncStatusText('offline', at, t)).toContain('14:05');
    expect(syncStatusText('offline', null, t)).toBe(t('sync.sheetOutOfSyncNever'));
    expect(syncStatusText('unshared', at, t)).toBe(t('sync.statusUnshared'));
    expect(syncStatusText('sharing', null, t)).toBe(t('sync.statusSharing'));
  });
});
