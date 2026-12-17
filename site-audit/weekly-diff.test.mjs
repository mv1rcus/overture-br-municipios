import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWeeklyComparison } from './weekly-diff.mjs';

const city = '3136702';
const options = { release: 'fixture', runId: '3', generatedAt: '2026-12-20T10:00:00Z', ids: [city, '3550308'] };
const before = { ...options, runId: '2', generatedAt: '2026-12-13T10:00:00Z' };
const lead = (id, verdict = 'ok', weeklyEvidence = 'http-ok', website = 'https://site.invalid/') => ({ id: `ovt:${id}`, verdict, website, weeklyEvidence });
function baseline(leads) {
  const first = createWeeklyComparison(before);
  assert.equal(first.markCity(city, structuredClone(leads)), 0);
  first.markCity('3550308', []);
  assert.equal(first.summary(), null);
  return first.baseline;
}

test('marks only clear downgrades for the same unique ID, URL and city', () => {
  const previous = baseline([
    ...['tls', '404', 'quality', 'timeout', 'latency', 'changed-url', 'blocked-now', 'duplicate-now', 'moved', 'still-ok'].map(id => lead(id)),
    lead('duplicate-before'), lead('duplicate-before'), lead('blocked-before', 'blocked', null), lead('already-bad', 'bad', 'structural-quality'),
  ]);
  const after = [
    lead('tls', 'bad', 'tls-certificate'), lead('404', 'down', 'http-404'), lead('quality', 'bad', 'structural-quality'),
    lead('timeout', 'down', null), lead('latency', 'bad', null), lead('changed-url', 'bad', 'tls-certificate', 'http://site.invalid/'),
    lead('blocked-now', 'blocked', null), lead('duplicate-now', 'bad', 'tls-certificate'), lead('duplicate-now'),
    lead('duplicate-before', 'down', 'http-410'), lead('blocked-before', 'down', 'http-410'), lead('already-bad', 'bad', 'structural-quality'),
    lead('new', 'down', 'http-410'), lead('still-ok'),
  ];
  const current = createWeeklyComparison({ ...options, previous });
  assert.equal(current.markCity(city, after), 3);
  assert.deepEqual(after.filter(l => l.newThisWeek).map(l => l.id), ['ovt:tls', 'ovt:404', 'ovt:quality']);
  assert.equal(current.markCity('3550308', [lead('moved', 'down', 'http-410')]), 0);
  assert.deepEqual(current.summary(), { previousRunId: '2', previousGeneratedAt: before.generatedAt, comparedSites: 5 });
});

test('a valid comparison with no changes is different from no eligible comparison', () => {
  const previous = baseline([lead('stable')]);
  const noChange = createWeeklyComparison({ ...options, previous });
  assert.equal(noChange.markCity(city, [lead('stable')]), 0);
  assert.equal(noChange.summary().comparedSites, 1);
  for (const changes of [{ release: 'new-release' }, { ids: [city] }, { runId: previous.runId }, { generatedAt: '2027-01-02T10:00:00Z' }]) {
    const incompatible = createWeeklyComparison({ ...options, ...changes, previous });
    assert.equal(incompatible.markCity(city, [lead('stable', 'down', 'http-410')]), 0);
    assert.equal(incompatible.summary(), null);
  }
});

test('new design rules do not make an older healthy site look newly degraded', () => {
  const previous = baseline([lead('old-layout')]);
  previous.version = 1;
  const current = createWeeklyComparison({ ...options, previous });
  const sites = [lead('old-layout', 'bad', 'structural-quality')];
  assert.equal(current.markCity(city, sites), 0);
  assert.equal(sites[0].newThisWeek, undefined);
  assert.equal(current.summary(), null);
});
