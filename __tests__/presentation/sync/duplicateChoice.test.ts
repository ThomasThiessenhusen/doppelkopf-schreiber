import type { PlayerLink } from '@/data/sync/syncState';
import { createPlayer } from '@/domain/models/player';
import { duplicateChoice } from '@/presentation/screens/sync/duplicateChoice';

const anna1 = { ...createPlayer({ playerName: 'Anna' }), id: 'la' };
const anna2 = { ...createPlayer({ playerName: 'Anna B' }), id: 'lb' };
const bernd = { ...createPlayer({ playerName: 'Bernd' }), id: 'lc' };

function links(entries: Record<string, PlayerLink>): Record<string, PlayerLink> {
  return entries;
}

describe('duplicateChoice', () => {
  test('ohne doppelten Gruppennamen keine Frage; Aliase und uebersprungene zaehlen nicht', () => {
    expect(
      duplicateChoice(
        'grp',
        links({
          g1: { localPlayerId: 'la', groupName: 'Anna' },
          g2: { localPlayerId: 'lc', groupName: 'Bernd' },
          g3: { localPlayerId: 'la', groupName: 'anna', aliasOf: 'g1' },
        }),
        [anna1, bernd],
        new Set(),
      ),
    ).toBeNull();
    const dup = links({
      g1: { localPlayerId: 'la', groupName: 'Anna' },
      g2: { localPlayerId: 'la', groupName: ' anna ' },
    });
    expect(duplicateChoice('grp', dup, [anna1], new Set(['grp:g1:g2']))).toBeNull();
  });

  test('beide verweisen auf denselben lokalen Spieler: keine Wahl noetig', () => {
    const res = duplicateChoice(
      'grp',
      links({
        g1: { localPlayerId: 'la', groupName: 'Anna' },
        g2: { localPlayerId: 'la', groupName: 'anna' },
      }),
      [anna1],
      new Set(),
    );
    expect(res).toMatchObject({ groupId: 'grp', name: 'Anna', sameLocal: true, key: 'grp:g1:g2' });
    expect(res!.options.map((o) => o.groupPlayerId)).toEqual(['g1', 'g2']);
  });

  test('verschiedene lokale Spieler: beide lokalen Namen als Optionen', () => {
    const res = duplicateChoice(
      'grp',
      links({
        g1: { localPlayerId: 'la', groupName: 'Anna' },
        g2: { localPlayerId: 'lb', groupName: 'ANNA' },
      }),
      [anna1, anna2],
      new Set(),
    );
    expect(res!.sameLocal).toBe(false);
    expect(res!.options).toEqual([
      { groupPlayerId: 'g1', localPlayerId: 'la', localName: 'Anna' },
      { groupPlayerId: 'g2', localPlayerId: 'lb', localName: 'Anna B' },
    ]);
  });
});
