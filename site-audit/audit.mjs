#!/usr/bin/env node
/**
 * Auditoria semanal de sites de negócios brasileiros (SemSite — detector de sites ruins).
 *
 * Lê a base aberta da Overture (data/manifest.json deste repositório), visita o site
 * registrado de cada negócio (uma requisição HTTP por site) e grava uma nota de 0 a 100
 * com os motivos em texto puro. Roda por shard no GitHub Actions; o job "combine" junta
 * os shards na branch `audit`, que o SemSite lê.
 *
 * Uso:
 *   node site-audit/audit.mjs --shard 0 --shards 32 --out /tmp/audit-out
 *   node site-audit/audit.mjs --cities 3170701,3550308 --out /tmp/audit-out   (teste local)
 *
 * Saída por cidade: <out>/<id>.json  { id, name, uf, checkedAt, leads: [...] }
 * e <out>/shots.json com a fila de prints (os K piores sites de cada cidade).
 *
 * Reservado para a Fase 3 (ideia registrada com o Marcus): cruzar com dados públicos
 * de CNPJ para priorizar negócio ativo e não dar lead de empresa fechada. O campo
 * `cnpj` já existe no JSON de saída, sempre null por enquanto.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { readWebsite } from './site-http.mjs';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const TIMEOUT_MS = 9000;
const SLOW_MS = 3000;
const VERY_SLOW_MS = 6000;
const BODY_CAP = 300 * 1024;
const CONCURRENCY = Number(process.env.AUDIT_CONCURRENCY || 16);
const SHOT_TOP = 40; // prints de TODO site vivo com nota baixa na cidade (teto de segurança; pedido do Marcus)

const SOCIAL_HOSTS = ['instagram.com', 'facebook.com', 'fb.com', 'wa.me', 'whatsapp.com', 'linktr.ee', 'tiktok.com', 'youtube.com', 'beacons.ai'];

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function realWebsite(websites) {
  for (const value of websites ?? []) {
    try {
      const raw = /^https?:\/\//i.test(value) ? value : `https://${value}`;
      const host = new URL(raw).hostname.toLowerCase().replace(/^www\./, '');
      if (host && !SOCIAL_HOSTS.some((s) => host === s || host.endsWith(`.${s}`))) return raw;
    } catch { /* valor inválido: ignora */ }
  }
  return null;
}

const input = arg('data', 'data');
async function readJson(file) {
  if (!/^(manifest\.json|[0-9]{7}(?:\.index\.json|(?:--[0-9]{4,})?\.json\.gz))$/.test(file)) throw new Error('Invalid input filename');
  const buf = await readFile(join(input,file));
  const raw = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf, { maxOutputLength: 32 * 1024 * 1024 }) : buf;
  return JSON.parse(raw.toString('utf8'));
}

async function cityRows(manifest, id) {
  const city = manifest.cities[id];
  if (!city.partitioned) return readJson(`${id}.json.gz`);
  const index = await readJson(`${id}.index.json`);
  const rows = [];
  for (const part of index.parts) {
    if (typeof part.file !== 'string' || !part.file.startsWith(`${id}--`)) throw new Error('City index references another municipality');
    const batch = await readJson(part.file);
    for (const row of batch) rows.push(row);
  }
  return rows;
}

const CERT_CODES = ['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'HOSTNAME_MISMATCH', 'UNABLE_TO_GET_ISSUER_CERT'];
const PARKED_RE = /em constru[cç][aã]o|em manuten[cç][aã]o|under construction|coming soon|dom[íi]nio estacionado|domain (is )?parked|domain for sale|dom[íi]nio (est[aá] )?[aà] venda|p[áa]gina padr[ãa]o|site for sale|este site est[aá] em constru[cç][aã]o|em breve estaremos no ar/i;
const GENERIC_TITLE_RE = /^(home|index|untitled( document)?|p[áa]gina inicial|welcome|document|site|meu site|minha p[áa]gina|nova p[áa]gina|default|test)$/i;

function copyrightYear(html) {
  let best = null;
  const re = /(?:©|&copy;|&#[xX]0*A9;|copyright|direitos reservados)[^0-9<>]{0,60}((?:19|20)\d{2})(?:\s*(?:[-–—]|a|até)\s*((?:19|20)\d{2}))?/gi;
  let m;
  while ((m = re.exec(html))) {
    const y = Number(m[2] ?? m[1]);
    if (y >= 1990 && y <= new Date().getFullYear() && (best === null || y > best)) best = y;
  }
  return best;
}

/** Testa um site ao vivo. Uma requisição HTTP; nunca lança — o pior caso vira "down". */
async function auditSite(website) {
  const started = Date.now();
  try {
    const res = await readWebsite(website, {
      timeout: TIMEOUT_MS, cap: BODY_CAP,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'accept-language': 'pt-BR,pt;q=0.9,en;q=0.5' },
    });
    const ms = res.responseAt - started;
    if (res.status === 403 || res.status === 401 || res.status === 429) {
      // 403 costuma ser bloqueio a robô (WAF/Cloudflare), não site morto: não vira motivo de lead.
      return { score: null, verdict: 'blocked', reasons: ['O site bloqueou o teste automático (comum com proteção anti-robô). Confira manualmente antes de abordar.'], ms };
    }
    if (res.status === 404 || res.status === 410) {
      return { score: 5, verdict: 'down', reasons: [`Página não encontrada (erro ${res.status}).`], ms, weeklyEvidence: `http-${res.status}` };
    }
    if (res.status >= 400) {
      return { score: 5, verdict: 'down', reasons: [`Site com erro (HTTP ${res.status}).`], ms };
    }
    const { html } = res;
    const reasons = [];
    let penalty = 0;
    let structuralPenalty = 0;
    if (res.protocol === 'http:') { structuralPenalty += 25; penalty += 25; reasons.push('Sem HTTPS: o navegador marca o site como "não seguro".'); }
    if (ms > VERY_SLOW_MS) { penalty += 20; reasons.push(`Lento para abrir (${(ms / 1000).toFixed(1)}s — o ideal é menos de 3s).`); }
    else if (ms > SLOW_MS) { penalty += 15; reasons.push(`Lento para abrir (${(ms / 1000).toFixed(1)}s — o ideal é menos de 3s).`); }
    if (html) {
      if (!/<meta[^>]+name=["']viewport["']/i.test(html)) { structuralPenalty += 25; penalty += 25; reasons.push('Não abre direito no celular (layout de computador espremido na tela).'); }
      if (PARKED_RE.test(html)) { penalty += 35; reasons.push('Página em construção, manutenção ou domínio estacionado.'); }
      const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? '';
      const host = new URL(website).hostname.replace(/^www\./, '');
      if (!title || GENERIC_TITLE_RE.test(title) || title.toLowerCase() === host.toLowerCase()) { penalty += 10; reasons.push('Sem título próprio na página (aparece genérico no Google).'); }
      const year = copyrightYear(html);
      const current = new Date().getFullYear();
      if (year !== null && year < current - 1) { penalty += 10; reasons.push(`Desatualizado: rodapé com copyright de ${year}.`); }
    }
    const score = Math.max(0, 100 - penalty);
    const verdict = score < 60 ? 'bad' : 'ok';
    // Do not call latency or calendar-driven scoring a new defect.
    const weeklyEvidence = res.status >= 200 && res.status < 300 && html
      ? (verdict === 'ok' ? 'http-ok' : structuralPenalty > 40 ? 'structural-quality' : undefined)
      : undefined;
    return { score, verdict, reasons, ms, weeklyEvidence };
  } catch (e) {
    const ms = Date.now() - started;
    const code = e?.cause?.code ?? e?.code ?? '';
    if (CERT_CODES.some((c) => String(code).includes(c))) {
      return { score: 30, verdict: 'bad', reasons: ['Certificado de segurança inválido ou vencido: o navegador mostra aviso de perigo antes de abrir.'], ms, weeklyEvidence: 'tls-certificate' };
    }
    const reason = e?.name === 'TimeoutError' || e?.name === 'AbortError' || e?.code === 'ABORT_ERR' ? 'não respondeu em 9s' : 'não foi possível conectar';
    return { score: 0, verdict: 'down', reasons: [`Site fora do ar (${reason}).`], ms: null };
  }
}

function leadId(raw) {
  return String(raw).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80);
}

async function auditCity(manifest, id) {
  const city = manifest.cities[id];
  const rows = await cityRows(manifest, id);
  if (!Array.isArray(rows) || rows.length !== city.count) throw new Error(`Incomplete Overture input for ${id}`);
  const targets = [];
  for (const r of rows) {
    const website = realWebsite(r.websites);
    if (website) targets.push({ r, website });
  }
  const leads = new Array(targets.length);
  let cursor = 0;
  async function worker() {
    while (cursor < targets.length) {
      const i = cursor++;
      const { r, website } = targets[i];
      const a = await auditSite(website);
      leads[i] = {
        id: `ovt:${r.id}`, n: r.n, cat: r.cat ?? null,
        phone: r.phones?.[0] ?? null, address: r.address ?? '',
        website, cnpj: null, // reservado: cruzamento CNPJ (negócio ativo) fica para a Fase 3
        ...a,
      };
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  const order = (l) => (l.score === null ? Number.POSITIVE_INFINITY : l.score);
  leads.sort((a, b) => order(a) - order(b));
  return {
    id, name: city.name, uf: city.uf, checkedAt: new Date().toISOString(),
    leads,
  };
}

async function main() {
  const out = arg('out', '/tmp/audit-out');
  const { mkdir, writeFile } = await import('node:fs/promises');
  await mkdir(out, { recursive: true });
  const manifest = await readJson('manifest.json');
  const only = arg('cities', null);
  let ids;
  if (only) {
    ids = only.split(',').map((s) => s.trim()).filter((id) => manifest.cities[id]);
  } else {
    const shard = Number(arg('shard', '0'));
    const shards = Number(arg('shards', '1'));
    // Cidades maiores primeiro, distribuídas em rodízio: equilibra os shards (SP fica sozinha no dela).
    ids = Object.entries(manifest.cities)
      .sort((a, b) => b[1].bytes - a[1].bytes)
      .map(([id]) => id)
      .filter((_, i) => i % shards === shard);
  }
  if (process.argv.includes('--validate-input')) {
    if (!only || !ids.length) throw new Error('Specify at least one known city for input validation');
    for (const id of ids) {
      const rows = await cityRows(manifest, id);
      if (rows.length !== manifest.cities[id].count) throw new Error(`Record count differs for ${id}`);
      console.log(JSON.stringify({ id, records: rows.length, websites: rows.filter(row => realWebsite(row.websites)).length }));
    }
    return;
  }
  console.log(`audit: ${ids.length} cidades neste shard`);
  const shotQueue = [];
  let done = 0;
  const failures = [];
  for (const id of ids) {
    const started = Date.now();
    try {
      const result = await auditCity(manifest, id);
      await writeFile(`${out}/${id}.json`, JSON.stringify(result));
      // Prints só dos sites ruins MAS no ar (um site fora do ar nao tem o que fotografar).
      const bad = result.leads.filter((l) => l.verdict === 'bad').slice(0, SHOT_TOP);
      for (const [rank, l] of bad.entries()) {
        shotQueue.push({ city: id, rank, id: l.id, website: l.website, shot: `shots/${id}/${leadId(l.id)}.jpg` });
      }
      done++;
      console.log(`[${done}/${ids.length}] ${result.name}-${result.uf}: ${result.leads.length} sites (${bad.length} ruins p/ print) em ${((Date.now() - started) / 1000).toFixed(0)}s`);
    } catch (e) {
      failures.push(id);
      console.error(`cidade ${id} falhou: ${e?.message ?? e}`);
    }
  }
  await writeFile(`${out}/shots.json`, JSON.stringify(shotQueue));
  if (failures.length) throw new Error(`${failures.length} cidades sem resultado; base anterior preservada.`);
  console.log(`audit: fim. ${shotQueue.length} prints na fila.`);
}

await main();
