import { httpUrl, type AjaxRequest } from './model.ts';

export const ajaxLimit = 100;
export const ajaxPortName = 'site-inspector-ajax';
export const ajaxTraceMarker = 'data-site-inspector-ajax-trace';

export type PendingAjax = {
  id: number; url: string; type: AjaxRequest['type']; startMs: number; startedAt: number;
};

export type AjaxOrder = 'newest' | 'duration' | 'size';

export function sortAjaxRows(requests: (AjaxRequest | PendingAjax)[], order: AjaxOrder, now: number) {
  const value = (request: AjaxRequest | PendingAjax) => {
    if (order === 'duration') return 'durationMs' in request ? request.durationMs : Math.max(0, now - request.startedAt);
    if (order === 'size') return 'bodyBytes' in request ? request.bodyBytes ?? -1 : -1;
    return request.startMs;
  };
  return [...requests].sort((a, b) => value(b) - value(a) || b.startMs - a.startMs);
}

export function resolvePendingAjax(pending: PendingAjax[], requests: AjaxRequest[],
  onMatch?: (request: AjaxRequest, id: number) => void) {
  const remaining = [...pending];
  for (const request of requests) {
    let match = -1;
    let tolerance = 150;
    for (const [index, item] of remaining.entries()) {
      if (item.type !== request.type || item.url !== request.url || request.startMs + request.durationMs < item.startMs) continue;
      const gap = Math.abs(item.startMs - request.startMs);
      if (gap < tolerance) { match = index; tolerance = gap; }
    }
    if (match >= 0) {
      const [finished] = remaining.splice(match, 1);
      onMatch?.(request, finished.id);
    }
  }
  return remaining;
}

type AjaxTiming = Pick<PerformanceResourceTiming,
  'name' | 'initiatorType' | 'startTime' | 'duration' | 'requestStart' | 'responseStart' |
  'responseEnd' | 'encodedBodySize' | 'decodedBodySize' | 'transferSize'> & {
  responseStatus?: number;
  contentType?: string;
};

export function collectAjax(entries: AjaxTiming[], origin: string) {
  const requests: AjaxRequest[] = [];
  let slowestJson: AjaxRequest | null = null;
  for (const entry of entries) {
    const type = entry.initiatorType;
    if (type !== 'fetch' && type !== 'xmlhttprequest') continue;
    const url = httpUrl(entry.name);
    if (!url) continue;
    const status = entry.responseStatus || null;
    const bodyVisible = entry.encodedBodySize > 0 || entry.decodedBodySize > 0 || status !== null;
    const timingVisible = url.origin === origin || entry.responseStart > 0;
    const request: AjaxRequest = {
      url: url.origin + url.pathname, type, status,
      startMs: Math.round(entry.startTime), durationMs: Math.round(entry.duration),
      waitMs: entry.requestStart > 0 && entry.responseStart >= entry.requestStart
        ? Math.round(entry.responseStart - entry.requestStart) : null,
      downloadMs: entry.responseStart > 0 && entry.responseEnd >= entry.responseStart
        ? Math.round(entry.responseEnd - entry.responseStart) : null,
      bodyBytes: bodyVisible ? entry.encodedBodySize : null,
      transferredBytes: timingVisible && (bodyVisible || (url.origin === origin && entry.transferSize > 0))
        ? entry.transferSize : null,
    };
    requests.push(request);
    const mime = entry.contentType?.split(';', 1)[0].trim().toLowerCase();
    const json = mime ? mime === 'application/json' || mime.endsWith('+json') : /\.json$/i.test(url.pathname);
    if (json && (!slowestJson || request.durationMs > slowestJson.durationMs)) slowestJson = request;
  }
  return { requests: keepLatestAjax(requests), slowestJson };
}

export function keepLatestAjax(requests: AjaxRequest[]) {
  return requests.sort((a, b) => b.startMs - a.startMs).slice(0, ajaxLimit);
}
