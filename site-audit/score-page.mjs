import { inspectMobileDesign } from './design-signals.mjs';

const SLOW_MS = 3000;
const VERY_SLOW_MS = 6000;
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

/** Classifies an HTTP response without fetching secondary resources. */
export function scorePage({ html, status, protocol, ms, website }) {
  const reasons = [];
  let penalty = 0;
  let structuralPenalty = 0;
  if (protocol === 'http:') { structuralPenalty += 25; penalty += 25; reasons.push('Sem HTTPS: o navegador marca o site como "não seguro".'); }
  if (ms > VERY_SLOW_MS) { penalty += 20; reasons.push(`Lento para abrir (${(ms / 1000).toFixed(1)}s — o ideal é menos de 3s).`); }
  else if (ms > SLOW_MS) { penalty += 15; reasons.push(`Lento para abrir (${(ms / 1000).toFixed(1)}s — o ideal é menos de 3s).`); }
  if (html) {
    const design = inspectMobileDesign(html);
    if (design.reason) {
      structuralPenalty += 45;
      penalty += 45;
      reasons.unshift(design.reason);
    } else if (design.missingViewport) {
      structuralPenalty += 25;
      penalty += 25;
      reasons.push('Sem configuração de tela para celular.');
    }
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
  const weeklyEvidence = status >= 200 && status < 300 && html
    ? (verdict === 'ok' ? 'http-ok' : structuralPenalty > 40 ? 'structural-quality' : undefined)
    : undefined;
  return { score, verdict, reasons, ms, weeklyEvidence };
}
