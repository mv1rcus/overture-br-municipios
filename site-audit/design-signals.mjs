// High-confidence layout clues from the initial HTML. This is not a visual
// verdict: the full CSS/JS may change how the page renders. No extra fetches.
const TAG_ATTRS = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const START_TAG = /<([\w:-]+)\b(?:[^'"<>]|"[^"]*"|'[^']*')*>/gi;

function attrs(tag) {
  const result = new Map();
  const source = tag.replace(/^<[\w:-]+\b/, '').slice(0, -1);
  for (const [, key, double, single, bare] of source.matchAll(TAG_ATTRS)) {
    if (!result.has(key.toLowerCase())) result.set(key.toLowerCase(), double ?? single ?? bare ?? '');
  }
  return result;
}

function fixedPixels(value = '', allowUnitless = false) {
  const match = /^(\d+(?:\.\d+)?)(px)?\s*(?:!important)?$/i.exec(value.trim());
  return match && (match[2] || allowUnitless) ? Number(match[1]) : 0;
}

function fixedStyle(style = '') {
  const parsed = new Map();
  for (const declaration of style.split(';')) {
    const found = /^\s*(width|min-width|max-width)\s*:\s*(.+)$/i.exec(declaration);
    if (found) {
      const key = found[1].toLowerCase();
      const prior = parsed.get(key);
      if (!/!important\s*$/i.test(prior ?? '') || /!important\s*$/i.test(found[2])) parsed.set(key, found[2]);
    }
  }
  const min = fixedPixels(parsed.get('min-width'));
  if (min >= 600) return min;
  const width = fixedPixels(parsed.get('width'));
  const max = parsed.get('max-width');
  return (!max || /^none\s*(?:!important)?$/i.test(max)) ? width : 0;
}

export function inspectMobileDesign(html) {
  // Ignore quoted templates and scripts. A partial response without a complete
  // head is not evidence that viewport settings were omitted.
  const source = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const head = /<head\b[^>]*>([\s\S]*?)<\/head\s*>/i.exec(source)?.[1];
  if (head === undefined) return { missingViewport: false, reason: null };
  const viewportTags = [...head.matchAll(START_TAG)]
    .filter(([, name]) => name.toLowerCase() === 'meta')
    .map(([tag]) => attrs(tag))
    .filter(values => values.get('name')?.trim().toLowerCase() === 'viewport');
  const missingViewport = viewportTags.length === 0;
  // A newer viewport tag may override an old one, so only infer a width when
  // the instruction is unambiguous. Treat 600 CSS px as desktop-sized here.
  if (viewportTags.length === 1) {
    const directives = viewportTags[0].get('content');
    const widths = [...(directives ?? '').matchAll(/(?:^|[,;])\s*width\s*=\s*([^,;\s]+)/gi)];
    const width = widths.length === 1 ? fixedPixels(widths[0][1], true) : 0;
    if (width >= 600) return { missingViewport, reason: `Layout no celular: a página pede uma tela fixa de ${width} px.` };
  }
  const body = source.match(/<body\b(?:[^'"<>]|"[^"]*"|'[^']*')*>/i);
  if (!body) return { missingViewport, reason: null };
  const bodyWidth = fixedStyle(attrs(body[0]).get('style'));
  if (bodyWidth >= 600) return { missingViewport, reason: `Layout no celular: o corpo da página tem largura fixa de ${bodyWidth} px.` };

  // A wide image or a normal data table inside the page is not a page layout.
  // Restrict this signal to the first visible top-level semantic page wrapper
  // (or a legacy table explicitly used for layout at the top level).
  const first = /^\s*(<(main|table|div)\b(?:[^'"<>]|"[^"]*"|'[^']*')*>)/i.exec(source.slice(body.index + body[0].length));
  if (first) {
    const values = attrs(first[1]);
    const style = values.get('style');
    const hidden = values.has('hidden') || values.get('aria-hidden') === 'true' || /(?:^|;)\s*display\s*:\s*none\b/i.test(style ?? '');
    if (!hidden) {
      const name = first[2].toLowerCase();
      const isLayoutTable = name === 'table' && missingViewport && /^(?:presentation|none)$/i.test(values.get('role') ?? '');
      const isPageShell = name === 'main' || (name === 'div' && /^(?:wrapper|wrap|site|site-wrapper|page|page-wrapper|container)$/i.test(values.get('id') ?? ''));
      const width = isPageShell ? fixedStyle(style) : isLayoutTable
        ? Math.max(fixedStyle(style), style ? 0 : fixedPixels(values.get('width'), true)) : 0;
      if (width >= 600) return { missingViewport, reason: `Layout no celular: o conteúdo principal tem largura fixa de ${width} px.` };
    }
  }
  return { missingViewport, reason: null };
}
