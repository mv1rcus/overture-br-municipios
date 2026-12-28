#!/usr/bin/env node
import { copyFile, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createWeeklyComparison } from './weekly-diff.mjs';
import { BASELINE_PATH, publishedBaseline } from './weekly-baseline.mjs';
import { planShards, unitFileName } from './shard-plan.mjs';

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`Missing --${name}`);
  return process.argv[i + 1];
}

const input = arg('in'), out = arg('out'), runId = arg('run-id');
const shardCount = Number(arg('shards'));
if (!/^\d+$/.test(runId) || !Number.isInteger(shardCount) || shardCount < 1 || shardCount > 100) throw new Error('Invalid run or lot count');
const expected = JSON.parse(await readFile(arg('expected'), 'utf8'));
const ids = Object.entries(expected.cities).sort((a, b) => b[1].bytes - a[1].bytes).map(([id]) => id);
if (!ids.length || ids.some(id => !/^\d{7}$/.test(id))) throw new Error('Invalid municipality manifest');
const entries = await readdir(input);
const lots = Array.from({ length: shardCount }, (_, i) => `notes-${runId}-${i}`);
if (lots.some(lot => !entries.includes(lot))) throw new Error('Missing lots for this run; snapshot not published');
const generatedAt = new Date().toISOString();
const decodeBaseline = bytes => JSON.parse(gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8'));
let previous = null;
if (process.argv.includes('--previous')) {
  previous = decodeBaseline(await readFile(arg('previous')));
} else {
  try {
    const bytes = await publishedBaseline();
    if (bytes) previous = decodeBaseline(bytes);
  } catch {
    // A missing history must not interrupt the normal feed or claim zero changes.
    console.warn('::warning::Weekly history unavailable; keeping the normal feed and starting a new baseline');
  }
}
const weekly = createWeeklyComparison({ previous, release: expected.release, runId, generatedAt, ids });
const totals = { sites: 0, down: 0, bad: 0, ok: 0, blocked: 0 };
const cities = {};
const plan = planShards(expected.cities, shardCount);
await mkdir(path.join(out, 'cities'), { recursive: true });
let screenshots = 0;
// Cidade grande chega dividida em partes, e as partes caem em lotes diferentes:
// primeiro junta tudo por município e só depois valida e grava, uma vez por cidade.
const byCity = new Map();
for (const [i, lot] of lots.entries()) {
  const notes = path.join(input, lot);
  const assigned = plan[i];
  const files = await readdir(notes);
  const cityFiles = files.filter(file => /^\d{7}(?:--p\d+)?\.json$/.test(file));
  const expectedFiles = assigned.map(unitFileName);
  if (cityFiles.length !== expectedFiles.length || expectedFiles.some(file => !cityFiles.includes(file))) throw new Error(`Incomplete or unexpected municipalities in lot ${i}`);
  for (const unit of assigned) {
    const part = JSON.parse(await readFile(path.join(notes, unitFileName(unit)), 'utf8'));
    if (part.id !== unit.id || !Number.isFinite(Date.parse(part.checkedAt)) || !Array.isArray(part.leads)) throw new Error(`Invalid municipality output: ${unit.id}`);
    const entry = byCity.get(unit.id) ?? { checkedAt: part.checkedAt, leads: [], lots: [] };
    if (Date.parse(part.checkedAt) > Date.parse(entry.checkedAt)) entry.checkedAt = part.checkedAt;
    if (entry.lots.at(-1) !== i) entry.lots.push(i);
    entry.leads.push(...part.leads);
    byCity.set(unit.id, entry);
  }
}
for (const [id, merged] of byCity) {
  const city = { id, name: expected.cities[id].name, uf: expected.cities[id].uf, checkedAt: merged.checkedAt, leads: merged.leads };
  const order = (lead) => (lead.score === null ? Number.POSITIVE_INFINITY : lead.score);
  city.leads.sort((a, b) => order(a) - order(b));
  const info = { name: expected.cities[id].name, uf: expected.cities[id].uf, checkedAt: city.checkedAt, sites: city.leads.length, down: 0, bad: 0, ok: 0, blocked: 0, worst: null };
  for (const lead of city.leads) {
    if (!['down','bad','ok','blocked'].includes(lead.verdict) || (lead.score !== null && (!Number.isInteger(lead.score) || lead.score < 0 || lead.score > 100)) || typeof lead.id !== 'string') throw new Error(`Invalid result in municipality ${id}`);
    info[lead.verdict]++;
    totals[lead.verdict]++;
    totals.sites++;
    if (lead.score !== null) info.worst = Math.min(info.worst ?? 100, lead.score);
    lead.shot = null;
    if (lead.verdict !== 'bad') continue;
    const filename = `${lead.id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0,80)}.jpg`;
    let copied = false;
    for (const lotIndex of merged.lots) {
      if (copied) break;
      const source = path.join(input, `shots-${runId}-${lotIndex}`, id, filename);
      const stat = await lstat(source).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (!stat?.isFile() || stat.size < 5000 || stat.size > 300000) continue;
      const image = await readFile(source);
      if (image[0] !== 0xff || image[1] !== 0xd8 || image.at(-2) !== 0xff || image.at(-1) !== 0xd9) continue;
      const dest = path.join(out, 'shots', id, filename);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(source, dest);
      lead.shot = `shots/${id}/${filename}`;
      screenshots++;
      copied = true;
    }
  }
  info.newThisWeek = weekly.markCity(id, city.leads);
  city.auditRunId = runId;
  cities[id] = info;
  await writeFile(path.join(out, 'cities', `${id}.json.gz`), gzipSync(JSON.stringify(city), { level: 6 }));
}
if (!totals.sites) throw new Error('No websites audited; snapshot not published');
const manifest = { release: expected.release, auditRunId: runId, weeklyFormat: 1, generatedAt, weeklyComparison: weekly.summary(), expectedCities: ids.length, screenshots, totals, cities };
await writeFile(path.join(out, BASELINE_PATH), gzipSync(JSON.stringify(weekly.baseline), { level: 6 }));
await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest));
console.log(`Run ${runId}: ${ids.length} municipalities, ${totals.sites} website records, ${screenshots} screenshots`);
