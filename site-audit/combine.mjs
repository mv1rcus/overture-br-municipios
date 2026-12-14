#!/usr/bin/env node
/**
 * Junta os shards da auditoria numa árvore só (branch `audit`), que o SemSite lê:
 *
 *   manifest.json            { release, generatedAt, totals, cities: { id: {...} } }
 *   cities/<id>.json.gz      { id, name, uf, checkedAt, leads: [...] }  (piores primeiro)
 *   shots/<id>/<lead>.jpg    print dos piores sites (quando o robô conseguiu abrir)
 *
 * Uso: node site-audit/combine.mjs --in <dir-com-os-shards> --out <dir-saida>
 * O diretório de entrada tem uma subpasta por shard, cada qual com <id>.json,
 * shots/... e shots.json (só os prints que existem de fato).
 */

import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const input = arg('in', '/tmp/audit-shards');
const out = arg('out', '/tmp/audit-combined');

const totals = { sites: 0, down: 0, bad: 0, ok: 0, blocked: 0 };
const cities = {};
let generatedAt = null;

await mkdir(path.join(out, 'cities'), { recursive: true });

for (const shardDir of await readdir(input)) {
  const dir = path.join(input, shardDir);
  if (!existsSync(path.join(dir, 'shots.json'))) continue;
  // Mapa de prints que existem: cidade -> leadId do site (pela ordem salva no audit).
  const shotBySite = new Map();
  for (const item of JSON.parse(await readFile(path.join(dir, 'shots.json'), 'utf8'))) {
    shotBySite.set(`${item.city}|${item.website}`, item.shot);
  }
  for (const file of await readdir(dir)) {
    if (!/^\d{7}\.json$/.test(file)) continue;
    const city = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
    for (const lead of city.leads) {
      lead.shot = shotBySite.get(`${city.id}|${lead.website}`) ?? null;
      totals.sites++;
      totals[lead.verdict] = (totals[lead.verdict] ?? 0) + 1;
    }
    cities[city.id] = {
      name: city.name, uf: city.uf, sites: city.leads.length,
      down: city.leads.filter((l) => l.verdict === 'down').length,
      bad: city.leads.filter((l) => l.verdict === 'bad').length,
      ok: city.leads.filter((l) => l.verdict === 'ok').length,
      blocked: city.leads.filter((l) => l.verdict === 'blocked').length,
      worst: city.leads.find((l) => l.score !== null)?.score ?? null,
    };
    if (!generatedAt || city.checkedAt > generatedAt) generatedAt = city.checkedAt;
    await writeFile(path.join(out, 'cities', file.replace(/\.json$/, '.json.gz')), gzipSync(JSON.stringify(city), { level: 6 }));
  }
  // Copia os prints deste shard.
  const shotsDir = path.join(dir, 'shots');
  if (existsSync(shotsDir)) await cp(shotsDir, path.join(out, 'shots'), { recursive: true });
}

const manifest = { release: 'weekly', generatedAt, totals, cities };
await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest));
console.log(`combine: ${Object.keys(cities).length} cidades, ${totals.sites} sites (${totals.down} fora do ar, ${totals.bad} ruins)`);
