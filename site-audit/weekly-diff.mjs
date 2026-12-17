import { createHash } from 'node:crypto';

// Bump when identity, evidence or scoring rules used here change. Old baselines
// then start a fresh comparison rather than manufacturing downgrades.
const VERSION = 2;
const MAX_GAP_MS = 8 * 24 * 60 * 60 * 1000;
const BAD_EVIDENCE = new Set(['tls-certificate', 'structural-quality']);
const DOWN_EVIDENCE = new Set(['http-404', 'http-410']);

function identity({ id, website }) {
  if (!/^ovt:[^\s]+$/.test(id) || typeof website !== 'string') return null;
  // Match the exact URL that was tested, including scheme, path and query.
  // False negatives are preferable to equating different landing pages.
  return createHash('sha256').update(JSON.stringify([id, website])).digest().subarray(0, 16).toString('base64url');
}

export function createWeeklyComparison({ previous, release, runId, generatedAt, ids }) {
  const previousTime = Date.parse(previous?.generatedAt);
  const elapsed = Date.parse(generatedAt) - previousTime;
  const comparable = previous?.version === VERSION && typeof release === 'string' && previous.release === release
    && typeof previous.runId === 'string' && previous.runId !== runId
    && elapsed > 0 && elapsed <= MAX_GAP_MS
    && Object.keys(previous.cities ?? {}).length === ids.length
    && ids.every(id => Array.isArray(previous.cities[id]));
  const baseline = { version: VERSION, release, runId, generatedAt, cities: {} };
  let comparedSites = 0;

  return {
    baseline,
    markCity(id, leads) {
      const seen = new Set(), duplicates = new Set();
      for (const { id: leadId } of leads) {
        if (seen.has(leadId)) duplicates.add(leadId);
        seen.add(leadId);
      }
      const prior = new Map(comparable ? previous.cities[id].map(key => [key.slice(1), key[0]]) : []);
      const keys = [];
      let newThisWeek = 0;
      for (const lead of leads) {
        delete lead.newThisWeek;
        const evidence = lead.weeklyEvidence;
        delete lead.weeklyEvidence;
        if (duplicates.has(lead.id)) continue;
        const ok = lead.verdict === 'ok' && evidence === 'http-ok';
        const problem = (lead.verdict === 'down' && DOWN_EVIDENCE.has(evidence))
          || (lead.verdict === 'bad' && BAD_EVIDENCE.has(evidence));
        if (!ok && !problem) continue;
        const hash = identity(lead);
        if (hash === null) continue;
        keys.push(`${ok ? 'o' : 'p'}${hash}`);
        const before = prior.get(hash);
        if (before === 'o' || before === 'p') comparedSites++;
        if (before === 'o' && problem) {
          lead.newThisWeek = true;
          // Preserve the actual observation, not an inference that the whole domain is down.
          lead.weeklyEvidence = evidence;
          newThisWeek++;
        }
      }
      baseline.cities[id] = keys;
      return newThisWeek;
    },
    summary() {
      return comparable && comparedSites > 0
        ? { previousRunId: previous.runId, previousGeneratedAt: previous.generatedAt, comparedSites }
        : null;
    },
  };
}
