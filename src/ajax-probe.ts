// This function is serialized and run in the inspected page's world.
export function installAjaxProbe(token: string, marker: string) {
  if (document.documentElement?.getAttribute(marker) !== token) return;

  const originalFetch = window.fetch;
  const xhr = XMLHttpRequest.prototype;
  const originalOpen = xhr.open;
  const originalSend = xhr.send;
  const xhrUrls = new WeakMap<XMLHttpRequest, string>();
  const post = window.postMessage.bind(window);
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

  function trackedFetch(this: unknown, input: RequestInfo | URL) {
    const start = performance.now();
    const result = Reflect.apply(originalFetch, this, arguments);
    if (active) {
      try {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url :
          input instanceof URL ? input.href : undefined;
        started('fetch', url, start);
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
    if (id !== undefined && this.readyState !== XMLHttpRequest.DONE) {
      this.addEventListener('loadend', () => {
        if (!active || this.status !== 0) return;
        try { post({ siteInspectorAjax: 'failed', token, id }, location.origin); } catch { /* The page may have navigated. */ }
      }, { once: true });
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
