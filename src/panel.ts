import { api, firefox } from './browser.ts';
import { ajaxLimit, ajaxPortName, ajaxTraceMarker, keepLatestAjax, resolvePendingAjax, sortAjaxRows, type AjaxOrder, type PendingAjax } from './ajax.ts';
import { installAjaxProbe } from './ajax-probe.ts';
import { formatBytes, httpUrl, type AjaxRequest, type Resource, type Snapshot, type Widget } from './model.ts';
import { describeBytes, fileSize, measureCdnFiles, needsCdnSize } from './resources.ts';
import { exportReport, summary } from './report.ts';
import { sizeLevel, type SizeKind } from './size-level.ts';

function byId<T extends HTMLElement = HTMLElement>(id: string) {
  return document.getElementById(id) as T;
}
const setText = (id: string, value: string) => { byId(id).textContent = value; };
const create = <Tag extends keyof HTMLElementTagNameMap>(tag: Tag, value: string) => {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
};
const button = (value: string, handler: () => void) => {
  const element = create('button', value);
  element.addEventListener('click', handler);
  return element;
};
const ms = (value: number | null) => value === null ? 'н/д' : value + ' мс';
let tabId: number | undefined;
let frameId = 0;
let snapshot: Snapshot | undefined;
let refreshToken = 0;
let ajaxPort: chrome.runtime.Port | undefined;
let traceToken: string | undefined;
let pendingAjax: PendingAjax[] = [];
let traceFailures: { url: string; detail: string }[] = [];
let elapsedTimer: number | undefined;
let responseIds = new WeakMap<AjaxRequest, number>();
const responseBodies = new Map<number, string>();
const expandedAjax = new WeakSet<AjaxRequest>();
let measureOnOpen = false;
let showOversizedImages = false;
const resourceKinds = ['image', 'script', 'style'] as const;
type ResourceFilter = (typeof resourceKinds)[number];
let resourceKind: ResourceFilter = 'image';
const measurements = new Map<ResourceFilter, { controller?: AbortController; status: string }>();

function notice(message: string) { setText('status', message); }
function highlight(key: string) {
  if (tabId === undefined) return;
  void api.tabs.sendMessage(tabId, { type: 'highlight', key }, { frameId }).then(result => {
    if (!result) notice('Элемент изменился. Откройте панель заново.');
  }, () => notice('Элемент недоступен в текущей вкладке.'));
}

function row(parent: HTMLElement, title: string, detail?: string, key?: string) {
  const article = document.createElement('article');
  article.append(create('strong', title));
  if (detail) article.append(create('p', detail));
  if (key) article.append(button('Показать на странице', () => highlight(key)));
  parent.append(article);
  return article;
}

function render() {
  const data = snapshot;
  setText('copy-status', '');
  for (const id of ['copy', 'json']) byId<HTMLButtonElement>(id).disabled = !data;
  for (const id of ['issues', 'resources', 'loading']) byId(id).replaceChildren();
  const findings = data?.findings ?? [];
  byId('first-issue').hidden = !findings.length;
  if (findings.length) setText('first-issue', findings[0].title);
  setText('domain', data?.domain ?? 'Текущая вкладка');
  setText('generation', data?.generation ? data.generation + ' · ' + data.generationSource : 'Не определено');
  setText('nodes', data ? new Intl.NumberFormat('ru-RU').format(data.nodes) : '—');
  setText('common', data?.versions.join(', ') || 'Не определено');
  byId('common').title = data?.commonSources.join('\n') ?? '';
  setText('issues-count', findings.length ? String(findings.length) : '—');
  setText('resources-count', '—');
  byId('resource-nav').hidden = !data;
  setText('load-count', '—');

  const issues = byId('issues');
  for (const finding of findings) {
    const card = row(issues, finding.title, finding.source, finding.key);
    card.append(create('p', finding.impact), create('small', finding.action));
  }
  if (!findings.length) issues.append(create('p', data ? 'В снимке страницы проблем не обнаружено.' : 'Снимок страницы недоступен.'));
  renderSlowRequests(data);
  renderAjax(data);
  renderSlowestJson(data);
  renderWidgets(data?.widgets ?? []);
  if (!data) return;

  renderResources(data);
  measureOpenedResources();
  setText('load-count', ms(data.timings.load));
  const loading = byId('loading');
  renderTimeline(loading, data.timings);
  loading.append(create('p', data.requestCount + ' запросов в Performance API'),
    create('p', 'Размер окна ' + data.viewport));
  if (data.requestBufferPossiblyFull) loading.append(create('p', 'Буфер ресурсов мог заполниться. Часть запросов может отсутствовать в снимке.'));
  if (firefox) loading.append(create('p', 'Для разбора выполнения JS запишите профиль в Firefox Profiler. Для проверки роста памяти сравните два снимка в панели «Память» DevTools.'));
}

function renderWidgets(widgets: Widget[]) {
  const pane = byId('widgets');
  const origin = byId<HTMLSelectElement>('widget-origin').value;
  const sort = byId<HTMLSelectElement>('widget-sort').value;
  byId('widget-controls').hidden = !widgets.length;
  pane.replaceChildren();
  const types = new Set(widgets.flatMap(widget => widget.type ? [widget.type] : []));
  const custom = widgets.filter(widget => widget.origin === 'custom').length;
  const customCount = widgets.some(widget => widget.origin === null) ? (custom ? '≥ ' + custom : 'н/д') : String(custom);
  setText('widgets-count', widgets.length
    ? `${widgets.length} · типов ${types.size} · кастомных ${customCount}`
    : snapshot ? 'Не определено' : '—');
  if (!widgets.length) {
    pane.append(create('p', snapshot ? 'Распознаваемая разметка виджетов не найдена.' : 'Снимок страницы недоступен.'));
    return;
  }

  const shown = widgets.filter(widget => origin === 'all' || (widget.origin ?? 'unknown') === origin);
  if (sort === 'nodes' || sort === 'images') shown.sort((a, b) => b[sort] - a[sort]);
  if (!shown.length) {
    pane.append(create('p', 'Нет виджетов с таким происхождением.'));
    return;
  }
  for (const widget of shown) {
    const item = document.createElement('article');
    item.className = 'widget-row';
    const title = create('strong', widget.type ?? 'Тип не определён');
    const metrics = create('small', `DOM ${widget.nodes} · Картинок ${widget.images}`);
    metrics.title = 'DOM-элементы и изображения внутри виджета';
    const show = button('Показать', () => highlight(widget.key));
    show.title = 'Показать виджет на странице';
    show.setAttribute('aria-label', 'Показать на странице: ' + title.textContent);
    item.append(title, metrics, show);
    pane.append(item);
  }
}

function resourceLabel(value: string) {
  const url = httpUrl(value);
  const name = url?.pathname.split('/').filter(Boolean).at(-1);
  if (!name) return url?.host ?? 'Без адреса';
  try { return decodeURIComponent(name); } catch { return name; }
}

function measureOpenedResources() {
  if (!measureOnOpen || !snapshot) return;
  measureOnOpen = false;
  if (!measurements.has(resourceKind)) void lookupCdnSizes(snapshot, resourceKind);
}

async function lookupCdnSizes(data: Snapshot, kind: ResourceFilter) {
  const files = data.resources.filter(file => file.kind === kind);
  if (measurements.get(kind)?.controller || !files.some(needsCdnSize)) return;
  const controller = new AbortController();
  measurements.set(kind, { controller, status: 'Проверяем размеры на CDN…' });
  renderResources(data);
  const result = await measureCdnFiles(files, controller.signal);
  if (measurements.get(kind)?.controller !== controller) return;
  measurements.set(kind, { status: result.measured
    ? `Получен вес для ${result.measured} из ${result.attempted} проверенных файлов.`
    : 'CDN не предоставил размер проверенных файлов.' });
  if (snapshot === data && resourceKind === kind) renderResources(data);
}

function sizeBadge(bytes: number, kind: SizeKind, fromCdn = false) {
  const level = sizeLevel(bytes, kind);
  const label = level === 'large' ? 'большой' : level === 'medium' ? 'средний' : '';
  const badge = create('span', formatBytes(bytes) + (label ? ' · ' + label : ''));
  badge.className = 'size-badge size-' + level;
  if (fromCdn) badge.title = 'Размер по данным CDN';
  return badge;
}

function resourceSizeBadge(file: Resource, kind: ResourceFilter) {
  const bytes = fileSize(file);
  if (bytes == null) return;
  const fromCdn = (kind === 'script' ? file.decodedBytes : file.bodyBytes) == null;
  return sizeBadge(bytes, kind, fromCdn);
}

function resourceRow(parent: HTMLElement, url: string, detail: string, options: { key?: string; size?: HTMLElement }) {
  const item = document.createElement('article');
  item.className = 'resource-row';
  const name = resourceLabel(url);
  const info = document.createElement('div');
  info.className = 'resource-row-info';
  const heading = document.createElement('div');
  heading.className = 'resource-row-heading';
  const title = create('strong', name);
  title.title = url;
  heading.append(title);
  if (options.size) heading.append(options.size);
  info.append(heading);
  if (detail) {
    const meta = create('small', detail);
    meta.title = detail;
    info.append(meta);
  }
  item.append(info);
  if (options.key) {
    const key = options.key;
    const locate = button('', () => highlight(key));
    locate.className = 'locate-resource';
    locate.title = 'Показать на странице';
    locate.setAttribute('aria-label', 'Показать на странице: ' + name);
    const namespace = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(namespace, 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const target = document.createElementNS(namespace, 'path');
    target.setAttribute('d', 'M12 2v4m0 12v4M2 12h4m12 0h4M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z');
    icon.append(target);
    locate.append(icon);
    item.append(locate);
  }
  parent.append(item);
}

function renderResources(data: Snapshot) {
  const pane = byId('resources');
  pane.replaceChildren();
  const pictures = new Map(data.pictures.map(image => [image.url, image]));
  const widgetType = (key: string | null) => data.widgets.find(widget => widget.key === key)?.type ?? null;
  setText('resources-count', data.requestCount + ' запросов');
  for (const kind of resourceKinds) {
    setText('resource-' + kind + '-count', String(data.resources.filter(resource => resource.kind === kind).length));
    byId('resource-' + kind).setAttribute('aria-pressed', String(kind === resourceKind));
  }
  const kind = resourceKind;
  const files = data.resources.filter(resource => resource.kind === kind);
  const outside = files.filter(file => file.external && file.source !== 'CDN InSales');
  const measuredFiles = files.some(file => fileSize(file) != null);
  if (!files.length) {
    pane.append(create('p', kind === 'image' && data.pictures.length
      ? 'На странице ' + data.pictures.length + ' элементов изображений. Браузер пока не сообщил о файлах.'
      : 'Файлы этого типа не найдены.'));
  } else {
    const counts = create('p', kind === 'image' ? 'Элементов на странице: ' + data.pictures.length :
      'Сторонних файлов: ' + outside.length);
    counts.className = 'resource-counts';
    pane.append(counts);
  }
  if (measuredFiles || (kind === 'script' && files.length)) pane.append(create('p', describeBytes(files, 'bodyBytes')));
  if (files.some(file => file.bytes !== null)) pane.append(create('small', describeBytes(files, 'bytes')));
  const measurement = measurements.get(kind);
  if (!measurement?.controller && files.some(needsCdnSize)) {
    const actions = document.createElement('div');
    actions.className = 'actions';
    const measure = button(measurement ? 'Проверить оставшиеся' : 'Узнать вес на CDN',
      () => void lookupCdnSizes(data, kind));
    measure.title = kind === 'script' ? 'Считает байты публичных скриптов, полученных с CDN InSales' :
      'Запрашивает заголовки публичных изображений на CDN InSales';
    actions.append(measure);
    pane.append(actions);
  }
  if (measurement) {
    const status = create('p', measurement.status);
    status.setAttribute('role', 'status');
    pane.append(status);
  }
  if (kind === 'image' && files.length && !measuredFiles) {
    pane.append(create('p', 'Пока вес неизвестен. Ниже самые крупные изображения по разрешению.'));
  }
  if (kind !== 'image' && outside.length) {
    pane.append(create('p', [...new Set(outside.flatMap(file => httpUrl(file.url)?.host ?? []))].join(', ')));
  }

  const candidates = kind === 'image' && !measuredFiles ? files.filter(file => pictures.get(file.url)?.pixels) : files;
  const top = [...candidates].sort((a, b) => {
    if (kind !== 'style') {
      const bySize = (fileSize(b) ?? -1) - (fileSize(a) ?? -1);
      if (bySize) return bySize;
      if (kind === 'image') return (pictures.get(b.url)?.pixels ?? 0) - (pictures.get(a.url)?.pixels ?? 0);
    }
    return b.maximumMs - a.maximumMs;
  });
  for (const file of top.slice(0, 5)) {
    const picture = pictures.get(file.url);
    const size = fileSize(file);
    const location = picture?.widget ? widgetType(picture.widget) : null;
    const info = [
      size == null && kind === 'script' ? 'Вес н/д' : '',
      picture?.pixels ? `${picture.natural} → ${picture.displayed} px` : '',
      location || file.source,
    ].filter(Boolean).join(' · ');
    resourceRow(pane, file.url, info, { key: picture?.key, size: resourceSizeBadge(file, kind) });
  }
  if (kind === 'image') {
    const oversized = data.pictures.filter(image => image.oversized);
    if (!oversized.length) return;
    const list = document.createElement('div');
    list.id = 'oversized-images';
    list.hidden = !showOversizedImages;
    const toggle = button('Можно уменьшить разрешение · ' + oversized.length, () => {
      showOversizedImages = !showOversizedImages;
      list.hidden = !showOversizedImages;
      toggle.setAttribute('aria-expanded', String(showOversizedImages));
    });
    toggle.className = 'resource-subheading';
    toggle.setAttribute('aria-controls', list.id);
    toggle.setAttribute('aria-expanded', String(showOversizedImages));
    const filesByUrl = new Map(files.map(file => [file.url, file]));
    for (const image of oversized.slice(0, 10)) {
      const file = filesByUrl.get(image.url);
      resourceRow(list, image.url, [image.natural + ' → ' + image.displayed + ' px', widgetType(image.widget)].filter(Boolean).join(' · '),
        { key: image.key, size: file && resourceSizeBadge(file, 'image') });
    }
    if (oversized.length > 10) list.append(create('small', 'Показано 10 из ' + oversized.length));
    pane.append(toggle, list);
  }
}

function renderSlowRequests(data: Snapshot | undefined) {
  const pane = byId('slow-requests');
  pane.replaceChildren();
  const slowest = data?.resources.filter(resource => resource.count > 0)
    .sort((a, b) => b.maximumMs - a.maximumMs).slice(0, 5) ?? [];
  if (!data || !slowest.length) {
    pane.append(create('p', data ? 'Браузер пока не предоставил замеры запросов.' : 'Замеры запросов появятся после открытия страницы.'));
    return;
  }
  renderTimeline(pane, data.timings, slowest);
}

function renderTimeline(pane: HTMLElement, timings: Snapshot['timings'], requests: Resource[] = []) {
  const markers = [
    { name: 'TTFB', at: timings.ttfb },
    { name: 'DOMContentLoaded', at: timings.dom },
    { name: 'window.load', at: timings.load },
  ];
  if (!requests.length && markers.every(marker => marker.at === null)) {
    pane.append(create('p', 'Замеры загрузки пока недоступны.'));
    return;
  }
  const scale = Math.max(1, ...markers.map(marker => marker.at ?? 0),
    ...requests.map(request => (request.slowestStartMs ?? 0) + request.maximumMs));
  const percent = (ms: number) => (Math.max(0, Math.min(ms / scale, 1)) * 100) + '%';
  const chart = document.createElement('div');
  chart.className = 'timeline';
  chart.setAttribute('role', 'group');
  chart.setAttribute('aria-label', 'Хронология от начала навигации');
  const axis = document.createElement('div');
  axis.className = 'timeline-axis';
  axis.append(create('span', '0 мс'), create('span', ms(scale)));
  chart.append(axis);

  function line(name: string, detail: string, start: number | null, duration?: number, source?: string) {
    const header = document.createElement('div');
    header.className = 'timeline-label';
    const label = create('span', name);
    if (source) label.title = source;
    header.append(label, create('small', detail));
    const track = document.createElement('div');
    track.className = 'timeline-track';
    track.setAttribute('aria-hidden', 'true');
    if (start !== null) {
      const mark = document.createElement('span');
      mark.className = duration === undefined ? 'timeline-point' : 'timeline-bar';
      mark.style.insetInlineStart = percent(start);
      if (duration !== undefined) mark.style.width = percent(duration);
      track.append(mark);
    }
    chart.append(header, track);
  }

  for (const { name, at } of markers) line(name, ms(at), at);
  for (const request of requests) {
    const start = request.slowestStartMs ?? null;
    const url = httpUrl(request.url);
    const name = url?.pathname.split('/').filter(Boolean).at(-1) || url?.host || request.url;
    const detail = start === null ? ms(request.maximumMs) :
      `${start}–${start + request.maximumMs} мс · ${ms(request.maximumMs)}`;
    line(name, detail, start, request.maximumMs, request.source + '\n' + request.url);
  }
  pane.append(chart);
}

function updateAjaxClocks() {
  const now = Date.now();
  const missing = pendingAjax.filter(item => now - item.startedAt >= 120_000);
  if (missing.length) {
    pendingAjax = pendingAjax.filter(item => now - item.startedAt < 120_000);
    traceFailures = [...missing.map(item => ({ url: item.url, detail: 'Нет итогового замера спустя 2 мин' })), ...traceFailures].slice(0, 5);
    renderAjax(snapshot);
    return;
  }
  for (const clock of byId('ajax').querySelectorAll<HTMLElement>('[data-ajax-started]')) {
    const elapsed = Math.max(0, Math.round(now - Number(clock.dataset.ajaxStarted)));
    clock.textContent = ms(elapsed);
    clock.dataset.load = latencyLevel(elapsed);
  }
}

function syncAjaxClock() {
  if (elapsedTimer !== undefined) window.clearInterval(elapsedTimer);
  elapsedTimer = undefined;
  if (pendingAjax.length && !document.hidden && !byId('ajax').hidden) {
    updateAjaxClocks();
    elapsedTimer = window.setInterval(updateAjaxClocks, 150);
  }
}

function latencyLevel(duration: number) {
  if (duration >= 1000) return 'large';
  if (duration >= 300) return 'medium';
  return 'normal';
}

function formatResponse(body: string) {
  if ((body.match(/[\[{]/g)?.length ?? 0) > 100) return body;
  try { return JSON.stringify(JSON.parse(body), null, 2); }
  catch { return body; }
}

function renderAjax(data: Snapshot | undefined) {
  const pane = byId('ajax-list');
  pane.replaceChildren();
  if (!data || (!data.ajax.length && !pendingAjax.length && !traceFailures.length)) {
    pane.append(create('p', data ? 'Пока нет fetch или XHR. Выполните действие на странице.' :
      'Откройте панель на странице, которую проверяете.'));
    syncAjaxClock();
    return;
  }

  const order = byId<HTMLSelectElement>('ajax-order').value as AjaxOrder;
  const capture = byId<HTMLInputElement>('ajax-capture').checked;
  const note = data.ajax.length === ajaxLimit
    ? 'Последние ' + ajaxLimit + ' завершённых запросов'
    : 'Завершённых запросов: ' + data.ajax.length;
  pane.append(create('p', pendingAjax.length ? note + ' · выполняется ' + pendingAjax.length : note));
  const bytes = (value: number | null) => value === null ? 'н/д' : formatBytes(value);
  for (const request of sortAjaxRows([...data.ajax, ...pendingAjax], order, Date.now())) {
    const url = new URL(request.url);
    const item = document.createElement('article');
    item.className = 'ajax-request';
    const path = create('strong', url.pathname);
    path.className = 'ajax-path';
    path.title = request.url;
    const metrics = document.createElement('span');
    metrics.className = 'ajax-metrics';
    const kind = request.type === 'xmlhttprequest' ? 'XHR' : 'fetch';
    if (!('durationMs' in request)) {
      const heading = document.createElement('div');
      heading.className = 'ajax-row';
      const clock = create('strong', '');
      clock.className = 'latency-badge';
      clock.dataset.ajaxStarted = String(request.startedAt);
      item.classList.add('ajax-pending');
      metrics.append(create('small', kind + ' · Выполняется'), clock);
      heading.append(path, metrics);
      item.append(heading);
      pane.append(item);
      continue;
    }

    const heading = create('button', '');
    heading.className = 'ajax-row ajax-row-button';
    heading.type = 'button';
    const state = create('small', [kind, request.status ? 'HTTP ' + request.status : ''].filter(Boolean).join(' · '));
    if (request.status !== null && request.status >= 400) state.classList.add('ajax-status-error');
    const time = create('span', ms(request.durationMs));
    time.className = 'latency-badge';
    time.dataset.load = latencyLevel(request.durationMs);
    metrics.append(state, time);
    if (request.bodyBytes !== null) metrics.append(sizeBadge(request.bodyBytes, 'ajax'));
    heading.append(path, metrics);

    const detail = document.createElement('div');
    detail.className = 'ajax-detail';
    detail.hidden = !expandedAjax.has(request);
    heading.setAttribute('aria-expanded', String(!detail.hidden));
    heading.onclick = () => {
      detail.hidden = !detail.hidden;
      if (detail.hidden) expandedAjax.delete(request);
      else expandedAjax.add(request);
      heading.setAttribute('aria-expanded', String(!detail.hidden));
    };
    detail.append(create('small', url.host + ' · Запуск +' + request.startMs + ' мс после навигации'));
    detail.append(create('small', 'Ожидание ' + ms(request.waitMs) + ' · Чтение ' + ms(request.downloadMs)));
    detail.append(create('small', 'Тело ответа ' + bytes(request.bodyBytes) + ' · Передано ' + bytes(request.transferredBytes)));
    const id = responseIds.get(request);
    const body = id === undefined ? undefined : responseBodies.get(id);
    if (body !== undefined) detail.append(create('pre', body));
    else detail.append(create('small', capture
      ? 'Ответ доступен для новых JSON-запросов к этому сайту размером до 64 КиБ.'
      : 'Включите «Показывать JSON ответов» и повторите действие на странице.'));
    item.append(heading, detail);
    pane.append(item);
  }
  for (const failed of traceFailures) {
    const item = row(pane, new URL(failed.url).pathname, failed.detail);
    item.className = 'ajax-request ajax-error';
  }
  syncAjaxClock();
}

function renderSlowestJson(data: Snapshot | undefined) {
  const request = data?.slowestJson;
  byId('slowest-json').hidden = !request;
  if (!request) return;
  const path = new URL(request.url).pathname;
  setText('json-duration', ms(request.durationMs));
  setText('json-path', path);
  byId('json-path').title = request.url;
}

function clearAjaxTrace() {
  traceToken = undefined;
  pendingAjax = [];
  traceFailures = [];
  responseBodies.clear();
  responseIds = new WeakMap();
  byId<HTMLInputElement>('ajax-capture').checked = false;
  syncAjaxClock();
}

function syncAjaxTrace() {
  const port = ajaxPort;
  if (!port) return;
  if (document.hidden || byId('ajax').hidden) {
    if (traceToken) port.postMessage({ trace: 'stop' });
    clearAjaxTrace();
    return;
  }
  if (traceToken) return;
  traceToken = crypto.randomUUID();
  port.postMessage({ trace: 'start', token: traceToken });
}

function stopAjax() {
  const port = ajaxPort;
  ajaxPort = undefined;
  clearAjaxTrace();
  port?.disconnect();
}

function connectAjax() {
  if (ajaxPort || document.hidden || tabId === undefined || !snapshot) return;
  const data = snapshot;
  const target = { tabId, frameIds: [frameId] };
  const port = api.tabs.connect(tabId, { frameId, name: ajaxPortName });
  ajaxPort = port;
  port.onMessage.addListener(message => {
    if (ajaxPort !== port || snapshot !== data) return;
    if (message.trace === 'ready' && traceToken && message.token === traceToken && typeof message.bodyEvent === 'string') {
      void api.scripting.executeScript({ target, world: 'MAIN', func: installAjaxProbe, args: [traceToken, ajaxTraceMarker, message.bodyEvent] }).catch(() => {});
      return;
    }
    if (message.trace === 'start' && traceToken && message.token === traceToken && !byId('ajax').hidden) {
      const request = message.request as PendingAjax;
      // A very fast request can reach Resource Timing before the page message.
      const completedNearStart = data.ajax.find(item => !responseIds.has(item) && item.url === request.url &&
        item.type === request.type && Math.abs(item.startMs - request.startMs) <= 3);
      if (completedNearStart) responseIds.set(completedNearStart, request.id);
      else pendingAjax = [...pendingAjax, request].slice(-ajaxLimit);
      renderAjax(data);
      return;
    }
    if (message.trace === 'body' && traceToken && message.token === traceToken &&
        byId<HTMLInputElement>('ajax-capture').checked && typeof message.body === 'string') {
      responseBodies.set(message.id, formatResponse(message.body));
      if (responseBodies.size > 12) {
        const oldest = responseBodies.keys().next();
        if (!oldest.done) responseBodies.delete(oldest.value);
      }
      if (!byId('ajax').hidden) renderAjax(data);
      return;
    }
    if (message.trace === 'failed' && traceToken && message.token === traceToken) {
      const failed = pendingAjax.find(item => item.id === message.id);
      if (failed) {
        pendingAjax = pendingAjax.filter(item => item.id !== failed.id);
        const elapsed = ms(Math.max(0, Math.round(Date.now() - failed.startedAt)));
        traceFailures = [{ url: failed.url, detail: 'XHR · Ошибка или отмена · ' + elapsed }, ...traceFailures].slice(0, 5);
        if (!byId('ajax').hidden) renderAjax(data);
      }
      return;
    }
    if (!Array.isArray(message.requests)) return;
    const requests = message.requests as AjaxRequest[];
    pendingAjax = resolvePendingAjax(pendingAjax, requests, (request, id) => responseIds.set(request, id));
    data.ajax = keepLatestAjax(message.initial ? requests : [...data.ajax, ...requests]);
    if (message.slowestJson && (!data.slowestJson || message.slowestJson.durationMs > data.slowestJson.durationMs)) {
      data.slowestJson = message.slowestJson;
      renderSlowestJson(data);
    }
    if (!byId('ajax').hidden) renderAjax(data);
  });
  port.onDisconnect.addListener(() => {
    void api.runtime.lastError;
    if (ajaxPort !== port) return;
    ajaxPort = undefined;
    clearAjaxTrace();
    if (!byId('ajax').hidden) renderAjax(snapshot);
  });
  syncAjaxTrace();
}

async function refresh() {
  const token = ++refreshToken;
  if (document.hidden) { stopAjax(); return; }
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  if (token !== refreshToken) return;
  stopAjax();
  for (const measurement of measurements.values()) measurement.controller?.abort();
  measurements.clear();
  showOversizedImages = false;
  if (tab?.id !== tabId) snapshot = undefined;
  tabId = tab?.id;
  if (tabId === undefined) { render(); return; }
  const target = tabId;
  // Start with the top frame. Preview frames are available when the extension can access them.
  try {
    const injections = await api.scripting.executeScript({ target: { tabId: target, allFrames: true }, files: ['inspect.js'] });
    const results = await Promise.all(injections.map(async entry => {
      const value = await api.tabs.sendMessage(target, { type: 'inspect' }, { frameId: entry.frameId }).catch(() => null) as Snapshot | null;
      return { value, frame: entry.frameId };
    }));
    const top = results.find(entry => entry.frame === 0);
    const preview = results.filter(entry => entry.value?.preview && entry.value.widgets.length)
      .sort((a, b) => b.value!.widgets.length - a.value!.widgets.length)[0];
    const chosen = preview ?? top ?? results[0];
    if (token !== refreshToken) return;
    snapshot = chosen?.value ?? undefined;
    frameId = chosen?.frame ?? 0;
    notice(snapshot ? '' : 'Данные страницы пока недоступны.');
  } catch {
    if (token !== refreshToken) return;
    snapshot = undefined;
    notice('Нажмите иконку расширения на нужной вкладке, чтобы открыть доступ к странице.');
  }
  render();
  connectAjax();
}

const panelTabs = ['overview-tab', 'slow-tab', 'ajax-tab'].map(id => byId<HTMLButtonElement>(id));
function selectPanelTab(selected: HTMLButtonElement) {
  for (const tab of panelTabs) {
    const active = tab === selected;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    byId(tab.getAttribute('aria-controls')!).hidden = !active;
  }
  syncAjaxTrace();
  if (!byId('ajax').hidden) renderAjax(snapshot);
}

for (const [index, tab] of panelTabs.entries()) {
  tab.onclick = () => selectPanelTab(tab);
  tab.onkeydown = event => {
    let target: HTMLButtonElement;
    switch (event.key) {
      case 'Home': target = panelTabs[0]; break;
      case 'End': target = panelTabs[panelTabs.length - 1]; break;
      case 'ArrowRight': target = panelTabs[(index + 1) % panelTabs.length]; break;
      case 'ArrowLeft': target = panelTabs[(index + panelTabs.length - 1) % panelTabs.length]; break;
      default: return;
    }
    event.preventDefault();
    selectPanelTab(target);
    target.focus();
  };
}

for (const id of ['widget-origin', 'widget-sort']) {
  byId(id).onchange = () => renderWidgets(snapshot?.widgets ?? []);
}
for (const heading of document.querySelectorAll('details > summary')) {
  const section = heading.closest('details')!;
  heading.addEventListener('click', () => {
    if (!section.open || section.getBoundingClientRect().top >= 0) return;
    // The native click collapses the section before the next frame.
    requestAnimationFrame(() => {
      if (!section.open) heading.scrollIntoView({ block: 'start' });
    });
  });
}
byId('ajax-order').onchange = () => renderAjax(snapshot);
byId<HTMLInputElement>('ajax-capture').onchange = event => {
  const enabled = (event.currentTarget as HTMLInputElement).checked;
  if (!enabled) responseBodies.clear();
  ajaxPort?.postMessage({ trace: 'json', enabled });
  renderAjax(snapshot);
};
byId('copy').onclick = async () => {
  if (!snapshot) return;
  try {
    await navigator.clipboard.writeText(summary(snapshot));
    setText('copy-status', 'Отчёт скопирован.');
  } catch { setText('copy-status', 'Копирование недоступно. Файл можно скачать в разделе «Данные для разработчика».'); }
};
byId('json').onclick = () => {
  if (!snapshot) return;
  const report = exportReport(snapshot, firefox ? 'Firefox' : 'Chrome');
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'mysite-inspector.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
for (const kind of resourceKinds) {
  byId('resource-' + kind).onclick = () => {
    resourceKind = kind;
    if (snapshot) renderResources(snapshot);
    measureOnOpen = true;
    measureOpenedResources();
  };
}
const resourcesSection = byId<HTMLDetailsElement>('resources-section');
resourcesSection.addEventListener('toggle', () => {
  measureOnOpen = resourcesSection.open;
  measureOpenedResources();
});
document.addEventListener('visibilitychange', () => void refresh());
api.tabs.onActivated.addListener(() => void refresh());
api.tabs.onUpdated.addListener((tab, changes) => {
  if (tab !== tabId) return;
  if (changes.status === 'loading') {
    stopAjax();
    ++refreshToken;
    snapshot = undefined;
    render();
  }
  if (changes.status === 'complete' || (changes.url && !traceToken)) void refresh();
});
api.runtime.onMessage.addListener(message => {
  if (message.type === 'inspect-tab') void refresh();
});
void refresh();
