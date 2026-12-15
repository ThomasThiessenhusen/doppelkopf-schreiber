/**
 * Vertragstests gegen den echten Sync-Server (Strato). Laufen nur, wenn
 * SYNC_BASE_URL gesetzt ist, z. B. https://mein-naechster-urlaub.de
 * PowerShell: $env:SYNC_BASE_URL='https://mein-naechster-urlaub.de'; $env:SYNC_SPIKE_SECRET='<spike_secret aus config.php>'; npx jest syncServer
 */
const BASE = process.env.SYNC_BASE_URL?.replace(/\/$/, '');

const SPIKE_SECRET = process.env.SYNC_SPIKE_SECRET ?? '';

const suite = BASE ? describe : describe.skip;

suite('sync server contract', () => {
  describe('spike', () => {
    it('antwortet per HTTPS mit PHP 8.4 und MariaDB', async () => {
      const res = await fetch(`${BASE}/spike.php?action=info`, {
        headers: { 'X-Admin-Token': 'abc123', 'X-Spike-Secret': SPIKE_SECRET },
      });
      const body = (await res.json()) as Record<string, unknown>;
      expect(BASE).toMatch(/^https:/);
      expect(String(body['phpVersion'])).toMatch(/^8\.4/);
      expect(body['pdoMariaDbOk']).toBe(true);
      expect(String(body['dbVersion'])).toMatch(/MariaDB/i);
      expect(body['headerSeen']).toBe('abc123');
    });

    it('spike.php ohne Geheimnis liefert 403 und keine Details', async () => {
      const res = await fetch(`${BASE}/spike.php?action=info`);
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toMatch(/8\.4|MariaDB/);
    });

    it('20 parallele Zaehler-Aufrufe liefern 20 verschiedene, lueckenlose Werte', async () => {
      const results = await Promise.all(
        Array.from({ length: 20 }, async () => {
          const res = await fetch(`${BASE}/spike.php?action=counter`, {
            headers: { 'X-Spike-Secret': SPIKE_SECRET },
          });
          return ((await res.json()) as { n: number }).n;
        }),
      );
      const sorted = [...results].sort((a, b) => a - b);
      const first = sorted[0]!;
      expect(sorted).toEqual(Array.from({ length: 20 }, (_, i) => first + i));
    });
  });

  describe('api', () => {
    it('unbekannte Route liefert 404 mit JSON {error}', async () => {
      const res = await fetch(`${BASE}/api/v1/nope`);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type') ?? '').toMatch(/application\/json/);
      expect(await res.json()).toEqual({ error: 'not_found' });
    });
  });
});
