import { api } from './browser.ts';
import { ajaxPortName, ajaxTraceMarker, collectAjax } from './ajax.ts';
import {
  commonVersion, duplicateResource, httpUrl, identifyPage, sourceFor, themeGeneration,
  type Picture, type ResourceKind, type Snapshot, type Widget,
} from './model.ts';
import { collectResources } from './resources.ts';

const selectors = '.layout[data-widget-drop-item-id], [data-sidebar-edit][data-widget-id], .editable-widget[data-widget-id], [data-widget]';
const state = globalThis as typeof globalThis & { insalesInspectorInstalled?: boolean };
const targets = new Map<string, Element>();

async function inspect(): Promise<Snapshot> {
  targets.clear();
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  const scripts = [...document.querySelectorAll<HTMLScriptElement>('script[src]')];
  const styles = [...document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]')];
  const images = [...document.images];
  const declared = new Map<string, ResourceKind>();
  for (const script of scripts) if (script.src) declared.set(script.src, 'script');
  for (const style of styles) if (style.href) declared.set(style.href, 'style');
  for (const image of images) if (image.currentSrc) declared.set(image.currentSrc, 'image');
  const loadedImages = images.filter(image => image.complete && image.naturalWidth > 0).map(image => image.currentSrc);
  const resources = collectResources(entries, declared, loadedImages, location.origin);

  const common = [...new Set([...scripts.map(script => script.src), ...entries.map(entry => entry.name)])].filter(commonVersion);
  const versions = [...new Set(common.map(url => commonVersion(url)!))];
  const wrappers = [...document.querySelectorAll(selectors)].filter(element => {
    if (element.matches('.layout[data-widget-drop-item-id]')) return true;
    if (element.querySelector('.layout[data-widget-drop-item-id]')) return false;
    return !element.matches('[data-widget]') || !element.parentElement?.closest(selectors);
  });
  const editor = !!document.querySelector('[data-sidebar-edit][data-widget-id], .editable-widget[data-widget-id]');
  const shopConfig = document.querySelector('meta[name="shop-config"][data-config]')?.getAttribute('data-config') ?? null;
  const generation = themeGeneration(shopConfig,
    document.querySelector('meta[name="insales-theme-generation"]')?.getAttribute('content') ??
      document.documentElement.getAttribute('data-insales-theme-generation'),
    wrappers.some(element => element.matches('.layout[data-widget-drop-item-id]')),
    [...scripts.map(script => script.src), ...styles.map(style => style.href)]);
  const platform = generation.generationSource === 'метаданные InSales' ? 'InSales · метаданные' : common.length ? 'InSales · Common JS' :
    wrappers.some(element => element.matches('.layout[data-widget-drop-item-id]')) || editor ? 'InSales · разметка виджетов' :
    [...declared.keys(), ...entries.map(entry => entry.name)].some(value => {
      const url = httpUrl(value);
      return url && sourceFor(url, location.origin) === 'CDN InSales';
    }) ? 'Вероятно InSales · CDN' : 'Платформа не определена';
  const widgets: Widget[] = wrappers.flatMap((element, index) => {
    if (platform === 'Платформа не определена') return [];
    const handle = [...element.classList].find(token => /^widget-type_[\w-]+$/.test(token))?.slice('widget-type_'.length);
    const editorType = [...element.querySelectorAll('[data-widget-type-id]')].find(item => item.closest(selectors) === element)
      ?.getAttribute('data-widget-type-id');
    const type = handle ?? (editorType && /^\d+$/.test(editorType) ? 'Тип #' + editorType : null);
    const key = 'w' + index;
    targets.set(key, element);
    const modern = element.matches('.layout[data-widget-drop-item-id]');
    return [{
      key, type, origin: modern && handle ? (handle.startsWith('system_') ? 'system' : 'custom') : null,
      nodes: element.getElementsByTagName('*').length, images: element.getElementsByTagName('img').length,
    }];
  });
  const widgetKeys = new Map([...targets].map(([key, element]) => [element, key]));
  const pictures: Picture[] = images.map((image, index) => {
    const key = 'i' + index;
    targets.set(key, image);
    const rect = image.getBoundingClientRect();
    const width = Math.round(rect.width);
    const height = Math.round(rect.height);
    let parent: Element | null = image;
    while (parent && !widgetKeys.has(parent)) parent = parent.parentElement;
    const ratio = devicePixelRatio || 1;
    return {
      key, url: httpUrl(image.currentSrc || image.src)?.href ?? '',
      widget: parent ? widgetKeys.get(parent)! : null,
      failed: image.complete && image.naturalWidth === 0 && !!image.currentSrc,
      oversized: width > 0 && height > 0 && image.naturalWidth > width * ratio * 2 && image.naturalHeight > height * ratio * 2,
      pixels: image.naturalWidth * image.naturalHeight,
      natural: `${image.naturalWidth} × ${image.naturalHeight}`, displayed: `${width} × ${height}`,
    };
  });
  const findings: Snapshot['findings'] = [];
  if (versions.length > 1) findings.push({
    title: 'Несколько версий Common JS', source: common.join(' · '),
    impact: 'Обработчики витрины могут конфликтовать или срабатывать повторно.',
    action: 'Проверить подключения темы и сторонних интеграций.',
  });
  for (const picture of pictures.filter(item => item.failed).slice(0, 20)) findings.push({
    title: 'Изображение не загрузилось', source: picture.url, key: picture.key,
    impact: 'Покупатель может видеть пустое место.', action: 'Проверить адрес и заменить недоступное изображение.',
  });
  const duplicates = (urls: string[], kind: 'script' | 'style') => {
    const counts = new Map<string, number>();
    for (const url of urls) if (url) counts.set(url, (counts.get(url) ?? 0) + 1);
    for (const [url, count] of counts) if (count > 1) findings.push(duplicateResource(url, kind, count));
  };
  duplicates(scripts.map(script => script.src), 'script');
  duplicates(styles.filter(style => !style.disabled).map(style => style.href), 'style');
  const { requests: ajax, slowestJson } = collectAjax(entries, location.origin);
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return {
    domain: location.host, page: identifyPage(location.pathname), platform,
    preview: editor || new URLSearchParams(location.search).has('theme_preview'),
    ...generation,
    commonSources: common, versions, widgets, pictures, resources, ajax, slowestJson,
    requestCount: entries.length, requestBufferPossiblyFull: entries.length >= 250, findings,
    timings: {
      ttfb: nav?.responseStart ? Math.round(nav.responseStart) : null,
      dom: nav?.domContentLoadedEventEnd ? Math.round(nav.domContentLoadedEventEnd) : null,
      load: nav?.loadEventEnd ? Math.round(nav.loadEventEnd) : null,
    },
    nodes: document.querySelectorAll('*').length,
    viewport: `${innerWidth} × ${innerHeight} · DPR ${devicePixelRatio}`, captured: Date.now(),
  };
}

if (!state.insalesInspectorInstalled) {
  state.insalesInspectorInstalled = true;
  api.runtime.onConnect.addListener(port => {
    if (port.name !== ajaxPortName) return;
    let initial = true;
    const observer = new PerformanceObserver(list => {
      const { requests, slowestJson } = collectAjax(list.getEntries() as PerformanceResourceTiming[], location.origin);
      if (initial || requests.length) {
        try { port.postMessage({ initial, requests, slowestJson }); }
        catch { observer.disconnect(); }
      }
      initial = false;
    });
    observer.observe({ type: 'resource', buffered: true });

    let traceToken: string | undefined;
    const jsonMarker = ajaxTraceMarker + '-json';
    let bodyEvent: string | undefined;
    function onBody(event: Event) {
      if (!traceToken || document.documentElement?.getAttribute(jsonMarker) !== traceToken) return;
      try {
        const detail = (event as CustomEvent).detail;
        if (typeof detail !== 'string' || detail.length > 65_560) return;
        const delimiter = detail.indexOf('\n');
        if (delimiter < 1 || delimiter > 16) return;
        const id = Number(detail.slice(0, delimiter));
        const body = detail.slice(delimiter + 1);
        if (Number.isSafeInteger(id) && id > 0 && body.length <= 65_536) {
          port.postMessage({ trace: 'body', token: traceToken, id, body });
        }
      } catch { /* Invalid or stale response sample. */ }
    }
    function onTrace(event: MessageEvent) {
      if ((event.source && event.source !== window) || event.origin !== location.origin) return;
      const data = event.data;
      if (!traceToken || data?.token !== traceToken || !Number.isSafeInteger(data.id)) return;
      if (data.siteInspectorAjax === 'failed') {
        port.postMessage({ trace: 'failed', token: traceToken, id: data.id });
        return;
      }
      if (data.siteInspectorAjax !== 'start' || !['fetch', 'xmlhttprequest'].includes(data.type) ||
          typeof data.url !== 'string' || data.url.length > 4096 ||
          !Number.isFinite(data.start) || data.start < 0 || data.start > performance.now() + 1000) return;
      const url = httpUrl(data.url);
      if (!url) return;
      port.postMessage({
        trace: 'start', token: traceToken,
        request: { id: data.id, type: data.type, url: url.origin + url.pathname, startMs: Math.round(data.start),
          startedAt: performance.timeOrigin + data.start },
      });
    }

    function stopTrace() {
      if (!traceToken) return;
      window.removeEventListener('message', onTrace);
      if (bodyEvent) document.removeEventListener(bodyEvent, onBody);
      bodyEvent = undefined;
      if (document.documentElement?.getAttribute(ajaxTraceMarker) === traceToken) {
        document.documentElement.removeAttribute(ajaxTraceMarker);
        document.documentElement.removeAttribute(jsonMarker);
      }
      document.dispatchEvent(new Event(ajaxTraceMarker + '-' + traceToken));
      traceToken = undefined;
    }

    port.onMessage.addListener(message => {
      if (message.trace === 'stop') stopTrace();
      if (message.trace === 'json' && traceToken && document.documentElement?.getAttribute(ajaxTraceMarker) === traceToken) {
        if (message.enabled === true) document.documentElement.setAttribute(jsonMarker, traceToken);
        else document.documentElement.removeAttribute(jsonMarker);
      }
      if (message.trace !== 'start' || typeof message.token !== 'string' || !document.documentElement) return;
      stopTrace();
      traceToken = message.token;
      document.documentElement.setAttribute(ajaxTraceMarker, traceToken!);
      window.addEventListener('message', onTrace);
      bodyEvent = 'site-inspector-response-' + crypto.randomUUID();
      document.addEventListener(bodyEvent, onBody);
      port.postMessage({ trace: 'ready', token: traceToken, bodyEvent });
    });
    port.onDisconnect.addListener(() => {
      observer.disconnect();
      stopTrace();
    });
  });
  api.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message.type === 'inspect') {
      void inspect().then(respond, () => respond(null));
      return true;
    }
    if (message.type === 'highlight') {
      const element = targets.get(message.key);
      if (!element?.isConnected) return respond(false);
      element.scrollIntoView({ block: 'center', behavior: 'instant' });
      element.animate([{ outline: '3px solid #00796b', outlineOffset: '3px' },
        { outline: '3px solid transparent', outlineOffset: '3px' }], { duration: 2300, easing: 'ease-in' });
      respond(true);
    }
  });
}
