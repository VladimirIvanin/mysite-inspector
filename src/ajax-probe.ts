// This function is serialized and run in the inspected page's world.
export function installAjaxProbe(token: string, marker: string, bodyEvent: string) {
  if (document.documentElement?.getAttribute(marker) !== token) return;

  const originalFetch = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const originalOpen = xhr.open;
  const originalSend = xhr.send;
  const xhrUrls = new WeakMap<XMLHttpRequest, string>();
  const post = window.postMessage.bind(window);
  const dispatch = document.dispatchEvent.bind(document);
  let sequence = 0;
  let active = true;

  function started(type: string, value: string | undefined, start: number) {
    if (!active || !value) return undefined;
    try {
      const url = new URL(value, document.baseURI);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
      const id = ++sequence;
      post({ siteInspectorAjax: 'start', token, id, type, start, url: url.origin + url.pathname }, location.origin);
      return id;
    } catch {
      return undefined;
    }
  }

  const maxBody = 64 * 1024;
  let readers = 0;

  function captureEnabled() {
    return active && document.documentElement?.getAttribute(marker + '-json') === token;
  }

  function jsonResponse(url: string, mime: string | null, length: string | null) {
    if (!url || !captureEnabled() || Number(length) > maxBody) return false;
    const type = mime?.split(';', 1)[0].trim().toLowerCase();
    return new URL(url, document.baseURI).origin === location.origin &&
      (type === 'application/json' || !!type?.endsWith('+json'));
  }

  function shareBody(id: number, body: string) {
    if (captureEnabled() && body && body.length <= maxBody && new TextEncoder().encode(body).byteLength <= maxBody) {
      dispatch(new CustomEvent(bodyEvent, { detail: id + '\n' + body }));
    }
  }

  async function readFetchBody(id: number, response: Response) {
    if (readers >= 4 || !jsonResponse(response.url, response.headers.get('Content-Type'),
      response.headers.get('Content-Length'))) return;
    const reader = response.clone().body?.getReader();
    if (!reader) return;
    readers++;
    const decoder = new TextDecoder();
    let body = '';
    let bytes = 0;
    let complete = false;
    try {
      while (captureEnabled()) {
        const chunk = await reader.read();
        if (chunk.done) {
          complete = true;
          shareBody(id, body + decoder.decode());
          break;
        }
        bytes += chunk.value.byteLength;
        if (bytes > maxBody) break;
        body += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      readers--;
      if (!complete) void reader.cancel().catch(() => {});
    }
  }

  function trackedFetch(this: unknown, input: RequestInfo | URL) {
    const start = performance.now();
    const result = Reflect.apply(originalFetch, this, arguments) as Promise<Response>;
    if (active) {
      try {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url :
          input instanceof URL ? input.href : undefined;
        const id = started('fetch', url, start);
        if (id !== undefined && captureEnabled() && url && new URL(url, document.baseURI).origin === location.origin) {
          return result.then(response => {
            void readFetchBody(id, response).catch(() => {});
            return response;
          });
        }
      } catch { /* A page object should not affect the original fetch result. */ }
    }
    return result;
  }

  function trackedOpen(this: XMLHttpRequest, _method: string, url: string | URL) {
    Reflect.apply(originalOpen, this, arguments);
    if (!active) return;
    xhrUrls.delete(this);
    if (typeof url === 'string') xhrUrls.set(this, url);
    else if (url instanceof URL) xhrUrls.set(this, url.href);
  }

  function trackedSend(this: XMLHttpRequest) {
    const start = performance.now();
    const result = Reflect.apply(originalSend, this, arguments);
    const id = started('xmlhttprequest', xhrUrls.get(this), start);
    if (id !== undefined) {
      const capture = captureEnabled();
      const inspect = () => {
        if (!active) return;
        try {
          if (this.status === 0) post({ siteInspectorAjax: 'failed', token, id }, location.origin);
          else if (capture && jsonResponse(this.responseURL, this.getResponseHeader('Content-Type'),
            this.getResponseHeader('Content-Length'))) {
            if (this.responseType === '' || this.responseType === 'text') shareBody(id, this.responseText);
            else if (this.responseType === 'json') shareBody(id, JSON.stringify(this.response));
          }
        } catch { /* The response may be unavailable to the page. */ }
      };
      if (this.readyState === XMLHttpRequest.DONE) inspect();
      else this.addEventListener('loadend', inspect, { once: true });
    }
    return result;
  }

  document.addEventListener(marker + '-' + token, () => {
    active = false;
    if (window.fetch === trackedFetch) window.fetch = originalFetch;
    if (xhr.open === trackedOpen) xhr.open = originalOpen;
    if (xhr.send === trackedSend) xhr.send = originalSend;
  }, { once: true });

  window.fetch = trackedFetch;
  xhr.open = trackedOpen as typeof xhr.open;
  xhr.send = trackedSend;
}
