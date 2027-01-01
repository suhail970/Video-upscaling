import WebSR from '@websr/websr';

const weightCache = new Map<string, any>();
const inflight = new Map<string, Promise<any>>();

async function fetchWeightBytes(url: string): Promise<ArrayBuffer> {
  const candidates = [url, `${url}?wsr=1`];
  let lastStatus = 0;
  for (const candidate of candidates) {
    const res = await fetch(candidate, { cache: 'no-store' });
    lastStatus = res.status;
    if (res.ok && res.status !== 204) {
      const buf = await res.arrayBuffer();
      if (buf.byteLength >= 4) return buf;
    }
  }
  throw new Error(`Failed to load model weights (HTTP ${lastStatus}, empty/intercepted): ${url}`);
}

export async function loadWeights(url: string, format: 'bin' | 'json'): Promise<any> {
  const cached = weightCache.get(url);
  if (cached) return cached;

  const existing = inflight.get(url);
  if (existing) return existing;

  const promise = (async () => {
    const parsed = format === 'bin'
      ? WebSR.parseBinaryWeights(await fetchWeightBytes(url))
      : JSON.parse(new TextDecoder().decode(await fetchWeightBytes(url)));
    weightCache.set(url, parsed);
    inflight.delete(url);
    return parsed;
  })().catch((err) => {
    inflight.delete(url);
    throw err;
  });

  inflight.set(url, promise);
  return promise;
}

export function isWeightsCached(url: string): boolean {
  return weightCache.has(url);
}

