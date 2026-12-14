import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const combine = fileURLToPath(new URL('./combine.mjs', import.meta.url));
for (const mode of ['complete-without-images', 'missing-lot', 'wrong-lot', 'missing-city']) {
  test(mode, () => {
    const work = mkdtempSync(join(tmpdir(), 'test-audit-'));
    try {
      const input = join(work, 'in'), output = join(work, 'out'), expected = join(work, 'expected.json');
      const lots = ['notes-123-0', mode === 'wrong-lot' ? 'notes-122-1' : 'notes-123-1'];
      const ids = ['3170701', '3550308'];
      writeFileSync(expected, JSON.stringify({ release: 'fixture', cities: Object.fromEntries(ids.map((id, i) => [id, { bytes: 2-i, name: id, uf: 'MG' }])) }));
      for (const [i, lot] of lots.entries()) {
        if (mode === 'missing-lot' && i === 1) continue;
        mkdirSync(join(input, lot), { recursive: true });
        if (mode === 'missing-city' && i === 1) continue;
        writeFileSync(join(input, lot, `${ids[i]}.json`), JSON.stringify({ id: ids[i], checkedAt: '2026-12-14T05:00:00Z', leads: [{ id: `test-${i}`, verdict: 'bad', score: 45, shot: 'invalid' }] }));
      }
      const run = () => execFileSync(process.execPath, [combine, '--in', input, '--out', output, '--expected', expected, '--shards', '2', '--run-id', '123'], { stdio: 'pipe' });
      if (mode === 'complete-without-images') {
        run();
        const snapshot = JSON.parse(readFileSync(join(output, 'manifest.json')));
        assert.equal(snapshot.auditRunId, '123');
        assert.equal(snapshot.expectedCities, 2);
        assert.equal(snapshot.totals.sites, 2);
        assert.equal(snapshot.screenshots, 0);
      } else {
        assert.throws(run);
        assert.throws(() => readFileSync(join(output, 'manifest.json')), { code: 'ENOENT' });
      }
    } finally { rmSync(work, { force: true, recursive: true }); }
  });
}
