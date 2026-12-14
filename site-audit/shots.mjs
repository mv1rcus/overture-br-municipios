#!/usr/bin/env node
/**
 * Prints dos piores sites (fila gerada pelo audit.mjs), com navegador headless.
 * Roda depois do audit.mjs no mesmo job. Falhas de um site não derrubam a fila:
 * o card do feed simplesmente aparece sem print.
 *
 * Uso: node site-audit/shots.mjs --list /tmp/audit-out/shots.json --out /tmp/audit-out
 * Requer: npx playwright install --with-deps chromium (feito no workflow).
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';
const CONCURRENCY = 8;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

const listPath = arg('list', '/tmp/audit-out/shots.json');
const out = arg('out', '/tmp/audit-out');
const queue = JSON.parse(await readFile(listPath, 'utf8'));
console.log(`shots: ${queue.length} prints para tirar`);

const browser = await chromium.launch();
let done = 0;
let cursor = 0;

async function worker() {
  const context = await browser.newContext({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
    userAgent: UA,
    ignoreHTTPSErrors: true, // o print mostra o que dá; o motivo "certificado" já está nos motivos
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  while (cursor < queue.length) {
    const item = queue[cursor++];
    const target = path.join(out, item.shot);
    if (existsSync(target)) { done++; continue; }
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await page.goto(item.website, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await page.waitForTimeout(4000);
      await page.screenshot({ type: 'jpeg', quality: 40, path: target });
      done++;
      if (done % 100 === 0) console.log(`shots: ${done}/${queue.length}`);
    } catch {
      // Site não abriu no navegador: sem print. O card mostra os motivos em texto.
    }
  }
  await context.close();
}

await Promise.all(Array.from({ length: CONCURRENCY }, worker));
await browser.close();
// Marca quais prints existem de fato, para o combine não referenciar imagem ausente.
const existing = queue.filter((item) => existsSync(path.join(out, item.shot)));
await writeFile(listPath, JSON.stringify(existing));
console.log(`shots: ${existing.length} prints salvos de ${queue.length} tentados`);
