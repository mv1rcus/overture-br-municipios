import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';

const combine = fileURLToPath(new URL('./combine.mjs', import.meta.url));

// São Paulo acima do limite de 6 MB é dividida em 3 partes de ~4 MB; o combine tem que
// juntar as partes de volta numa cidade só e barrar a publicação se faltar uma parte.
function fixture(mode) {
  const work = mkdtempSync(join(tmpdir(), 'test-pieces-'));
  const input = join(work, 'in'), output = join(work, 'out'), expected = join(work, 'expected.json');
  writeFileSync(expected, JSON.stringify({
    release: 'fixture',
    cities: {
      3550308: { bytes: 12 * 1024 * 1024, name: 'São Paulo', uf: 'SP' },
      3106200: { bytes: 1024 * 1024, name: 'Belo Horizonte', uf: 'MG' },
    },
  }));
  const lots = {
    'notes-999-0': { '3550308--p0.json': { id: '3550308', checkedAt: '2026-12-27T20:00:00Z', leads: [{ id: 'sp-a', verdict: 'ok', score: 90 }] }, '3550308--p2.json': { id: '3550308', checkedAt: '2026-12-27T20:10:00Z', leads: [{ id: 'sp-c', verdict: 'down', score: 0 }] } },
    'notes-999-1': { '3550308--p1.json': { id: '3550308', checkedAt: '2026-12-27T20:05:00Z', leads: [{ id: 'sp-b', verdict: 'bad', score: 40 }] }, '3106200.json': { id: '3106200', checkedAt: '2026-12-27T20:06:00Z', leads: [{ id: 'bh-a', verdict: 'ok', score: 80 }] } },
  };
  for (const [lot, files] of Object.entries(lots)) {
    mkdirSync(join(input, lot), { recursive: true });
    for (const [name, body] of Object.entries(files)) {
      if (mode === 'missing-piece' && name === '3550308--p2.json') continue;
      writeFileSync(join(input, lot, name), JSON.stringify(body));
    }
  }
  const run = () => execFileSync(process.execPath, [combine, '--in', input, '--out', output, '--expected', expected, '--shards', '2', '--run-id', '999'], { stdio: 'pipe' });
  return { work, output, run };
}

test('pieces of one municipality are merged back into a single city', () => {
  const { work, output, run } = fixture('complete');
  try {
    run();
    const snapshot = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
    assert.equal(snapshot.expectedCities, 2);
    assert.equal(snapshot.totals.sites, 4);
    assert.equal(snapshot.cities['3550308'].sites, 3);
    assert.equal(snapshot.cities['3550308'].checkedAt, '2026-12-27T20:10:00Z');
    const city = JSON.parse(gunzipSync(readFileSync(join(output, 'cities', '3550308.json.gz'))).toString('utf8'));
    assert.deepEqual(city.leads.map((lead) => lead.id), ['sp-c', 'sp-b', 'sp-a']);
    // O feed do SemSite lê name/uf do arquivo da cidade: a junção não pode perdê-los.
    assert.equal(city.name, 'São Paulo');
    assert.equal(city.uf, 'SP');
  } finally { rmSync(work, { force: true, recursive: true }); }
});

test('a missing piece of a split municipality blocks publication', () => {
  const { work, output, run } = fixture('missing-piece');
  try {
    assert.throws(run);
    assert.throws(() => readFileSync(join(output, 'manifest.json')), { code: 'ENOENT' });
  } finally { rmSync(work, { force: true, recursive: true }); }
});
