import { formatBytes, httpUrl, knownBytes, sourceFor, type Resource, type ResourceKind } from './model.ts';

type Timing = Pick<PerformanceResourceTiming,
  'name' | 'initiatorType' | 'startTime' | 'duration' | 'transferSize' | 'decodedBodySize' | 'encodedBodySize'> & {
  responseStatus?: number;
};

export function collectResources(
  entries: Timing[], declared: Map<string, ResourceKind>, loadedImages: string[], origin: string,
) {
  const resources = new Map<string, Resource>();
  function resource(url: URL, kind: ResourceKind) {
    const key = kind + ':' + url.href;
    const existing = resources.get(key);
    if (existing) return existing;
    const item: Resource = {
      url: url.href, kind, external: url.origin !== origin, source: sourceFor(url, origin),
      bytes: null, bodyBytes: null, maximumMs: 0, count: 0,
    };
    resources.set(key, item);
    return item;
  }
  for (const entry of entries) {
    const url = httpUrl(entry.name);
    if (!url) continue;
    const kind = declared.get(url.href) ?? (
      entry.initiatorType === 'img' || /[.@](?:avif|webp|gif|png|jpe?g|svg|ico)$/i.test(url.pathname) ? 'image' :
      entry.initiatorType === 'script' || /\.m?js$/i.test(url.pathname) ? 'script' :
      /\.css$/i.test(url.pathname) ? 'style' : 'other'
    );
    if (kind === 'image' && (entry.responseStatus ?? 0) >= 400) continue;
    const item = resource(url, kind);
    const bytes = knownBytes(entry);
    if (item.count === 0) item.bytes = bytes;
    else if (item.bytes !== null && bytes !== null) item.bytes += bytes;
    else item.bytes = null;
    if (entry.encodedBodySize > 0) item.bodyBytes = entry.encodedBodySize;
    if (kind === 'script' && entry.decodedBodySize > 0) item.decodedBytes = entry.decodedBodySize;
    const duration = Math.round(entry.duration);
    if (item.count === 0 || duration > item.maximumMs) {
      item.maximumMs = duration;
      item.slowestStartMs = Math.round(entry.startTime);
    }
    item.count++;
  }
  for (const value of loadedImages) {
    const url = httpUrl(value);
    if (url) resource(url, 'image');
  }
  return [...resources.values()];
}

export function describeBytes(files: Resource[], field: 'bytes' | 'bodyBytes') {
  let total = 0;
  let measured = 0;
  for (const file of files) {
    const value = field === 'bodyBytes' ? fileSize(file) : file.bytes;
    if (value == null) continue;
    total += value;
    measured++;
  }
  const scripts = files.length > 0 && files.every(file => file.kind === 'script');
  const label = field === 'bytes' ? 'Передано' : scripts ? 'Размер JS после распаковки' : 'Размер файлов';
  return label + ' ' + (measured ? formatBytes(total) : 'н/д') +
    (files.length ? ' · данные для ' + measured + ' из ' + files.length : '') +
    (field === 'bodyBytes' && files.some(file => (file.kind === 'script' ? file.decodedBytes : file.bodyBytes) == null && file.cdnBytes != null) ? ' · включая оценку по CDN' : '');
}

export function cdnAssetUrl(file: Pick<Resource, 'url' | 'kind'>) {
  const url = httpUrl(file.url);
  if (!url || url.origin !== 'https://cdn.insales-shop.ru' || url.username || url.password || url.search) return;
  const path = url.pathname;
  if (/%2f|%5c|%00/i.test(path)) return;
  const themeAsset = /^\/assets\/\d+\/\d+\/\d+\/\d+\//;
  if (file.kind === 'image') {
    const uploads = /^\/files\/\d+\/\d+\/\d+\//;
    const resized = /^\/r\/[\w-]+\/(?:[\w:-]+\/)+plain\/(?:files\/\d+\/\d+\/\d+\/|images\/(?:collections|products)\/\d+\/\d+\/\d+\/)/;
    if (!/[.@](?:avif|webp|gif|png|jpe?g|svg|ico)$/i.test(path) ||
        ![themeAsset, uploads, resized].some(pattern => pattern.test(path))) return;
  } else if (file.kind === 'script') {
    const platformAsset = /^\/assets\/(?:common-js\/|vue-ui\/|static-versioned\/v?\d+(?:\.\d+)*\/static\/)/;
    if (!/\.(?:m?js)$/i.test(path) || ![themeAsset, platformAsset].some(pattern => pattern.test(path))) return;
  } else return;
  url.hash = '';
  return url.href;
}

export function fileSize(file: Resource) {
  return (file.kind === 'script' ? file.decodedBytes : file.bodyBytes) ?? file.cdnBytes;
}

export function needsCdnSize(file: Resource) {
  return fileSize(file) == null && cdnAssetUrl(file) !== undefined;
}

export async function measureCdnFiles(files: Resource[], signal: AbortSignal) {
  const scripts = files[0]?.kind === 'script';
  const candidates = files.filter(needsCdnSize).slice(0, scripts ? 20 : 60);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
  let next = 0;
  let measured = 0;
  let remainingScriptBytes = 6 * 1024 * 1024;
  const imageHeaders = { Accept: 'image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8' };
  const worker = async () => {
    while (!deadline.aborted && next < candidates.length) {
      const file = candidates[next++];
      const url = cdnAssetUrl(file)!;
      try {
        const script = file.kind === 'script';
        if (script && remainingScriptBytes <= 0) return;
        const response = await fetch(url, {
          method: script ? 'GET' : 'HEAD', headers: script ? undefined : imageHeaders,
          credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
          signal: AbortSignal.any([deadline, AbortSignal.timeout(3500)]),
        });
        const mime = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
        const expectedType = script ? /^(?:text|application)\/(?:x-)?(?:javascript|ecmascript)$/.test(mime) : mime.startsWith('image/');
        if (!response.ok || !expectedType) {
          await response.body?.cancel();
          continue;
        }
        let bytes = 0;
        if (script) {
          const reader = response.body?.getReader();
          if (!reader) continue;
          let complete = false;
          try {
            while (remainingScriptBytes > 0 && bytes <= 2 * 1024 * 1024) {
              const chunk = await reader.read();
              if (chunk.done) { complete = true; break; }
              bytes += chunk.value.byteLength;
              remainingScriptBytes -= chunk.value.byteLength;
            }
          } finally {
            if (!complete) await reader.cancel();
          }
          if (!complete) continue;
        } else {
          const length = response.headers.get('Content-Length');
          if (length && /^[0-9]+$/.test(length)) bytes = Number(length);
        }
        if (Number.isSafeInteger(bytes) && bytes > 0) {
          file.cdnBytes = bytes;
          measured++;
        }
      } catch {
        // A blocked or unavailable response leaves the file size unknown.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, candidates.length) }, worker));
  return { measured, attempted: next };
}
