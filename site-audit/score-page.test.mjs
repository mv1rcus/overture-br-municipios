import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scorePage } from './score-page.mjs';

const responsive = '<meta content=width=device-width name=VIEWPORT>';
const page = (meta, body = '<main>Catálogo</main>') => `<!doctype html><html><head><title>Estúdio Horizonte</title>${meta}</head><body>${body}</body></html>`;
const score = (html, extra) => scorePage({ html, status: 200, protocol: 'https:', ms: 250, website: 'https://studio.example', ...extra });

test('finds fixed-width layout independently of HTTPS and speed', () => {
  for (const html of [
    page('<meta content="width=980, initial-scale=1" name="Viewport">'),
    page('<meta name=viewport content=width=980>'),
    page(responsive, '<main style="min-width:960px">Catálogo</main>'),
    page(responsive, '<div id=wrapper style="width:960px">Catálogo</div>'),
    page('', '<table role=presentation width=960><tr><td>Menu</td></tr></table>'),
    page(responsive).replace('<body>', '<body style="width:900px">'),
  ]) {
    const result = score(html);
    assert.equal(result.verdict, 'bad');
    assert.equal(result.weeklyEvidence, 'structural-quality');
    assert.equal(result.score, 55);
    assert.match(result.reasons[0], /^Layout no celular:/);
    assert.ok(result.reasons.every(reason => !reason.includes('HTTPS')));
  }
});

test('does not flag modern responsive designs, wide media, data tables or capped wrappers', () => {
  for (const html of [
    page(responsive, '<main><img width=1500><table width=1100><caption>Preços</caption></table></main>'),
    page(responsive, '<main style="width:1080px;max-width:100%">Catálogo</main>'),
    page(`${responsive}<template><meta name=viewport content="width=1000"></template>`),
    page(`${responsive}<!-- <meta name=viewport content="width=1000"> -->`),
    page(responsive, '<main style="display:none;min-width:900px" hidden></main><main>Catálogo</main>'),
    page(`${responsive}<meta name=viewport content="width=850">`),
  ]) assert.equal(score(html).score, 100, html);
});

test('does not equate old copyright, missing viewport alone, or truncated head with bad design', () => {
  const old = score(page(responsive, '<main>Catálogo</main><footer>Copyright 2012</footer>'));
  assert.equal(old.verdict, 'ok');
  const noViewport = score(page(''));
  assert.equal(noViewport.verdict, 'ok');
  assert.equal(noViewport.score, 75);
  assert.equal(score('<html><head><title>Estúdio Horizonte</title>').score, 100);
});

test('retains the existing security scoring and weekly structural evidence', () => {
  const result = score(page(''), { protocol: 'http:' });
  assert.equal(result.verdict, 'bad');
  assert.equal(result.weeklyEvidence, 'structural-quality');
  assert.match(result.reasons[0], /Sem HTTPS/);
});
