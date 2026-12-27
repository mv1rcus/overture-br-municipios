import http from 'node:http';
import https from 'node:https';

// For untrusted origins, use a fresh socket and the streaming core HTTP client.
// A bad response is an error for one site, not a parser failure for the whole batch.
//
// Every request runs against one hard deadline: a plain (referenced) timer aborts
// the socket and rejects, so a site that never answers can never leave the audit
// waiting on a promise that will not settle. A timer created by AbortSignal.timeout
// does not hold the event loop open, and Node then exits with code 13
// ("unsettled top-level await"), which used to kill a whole shard mid-run.
export async function readWebsite(startUrl, { timeout, cap, headers }) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error('Website did not answer in time'), { name: 'TimeoutError' }));
    }, timeout);
  });
  try {
    return await Promise.race([
      readFollowingRedirects(startUrl, { signal: controller.signal, cap, headers }),
      deadline,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function readFollowingRedirects(startUrl, { signal, cap, headers }) {
  let url = new URL(startUrl);
  for (let hop = 0; hop <= 5; hop++) {
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
      throw new Error('Unsupported website URL');
    }
    const response = await new Promise((resolve, reject) => {
      const request = (url.protocol === 'https:' ? https : http).get(url, { signal, agent: false, headers }, resolve);
      request.on('error', reject);
    });
    const status = response.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
      response.destroy();
      url = new URL(response.headers.location, url);
      continue;
    }
    const responseAt = Date.now();
    if (status >= 300) {
      response.destroy();
      return { status, html: '', responseAt, protocol: url.protocol };
    }
    const chunks = [];
    let total = 0;
    try {
      for await (const chunk of response) {
        const bounded = chunk.subarray(0, cap - total);
        chunks.push(bounded);
        total += bounded.length;
        if (total >= cap) break;
      }
    } catch (error) {
      // A body cut by the deadline is a timeout, not a parse failure for the batch.
      if (!signal.aborted) throw error;
      throw Object.assign(new Error('Website did not answer in time'), { name: 'TimeoutError' });
    }
    return { status, html: Buffer.concat(chunks).toString('utf8'), responseAt, protocol: url.protocol };
  }
  throw new Error('Too many redirects');
}
