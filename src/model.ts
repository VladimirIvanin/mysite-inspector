export type ResourceKind = 'image' | 'script' | 'style' | 'other';
export type Resource = {
  url: string; kind: ResourceKind; external: boolean; source: string;
  bytes: number | null; bodyBytes?: number | null; decodedBytes?: number; cdnBytes?: number; maximumMs: number; slowestStartMs?: number; count: number;
};
export type Widget = {
  key: string; type: string | null; origin: 'system' | 'custom' | null;
  nodes: number; images: number;
};
export type Picture = {
  key: string; url: string; widget: string | null; failed: boolean; oversized: boolean;
  natural: string; displayed: string; pixels?: number;
};
export type Finding = {
  title: string; source: string; impact: string; action: string; key?: string;
};
export type AjaxRequest = {
  url: string; type: 'fetch' | 'xmlhttprequest'; status: number | null;
  startMs: number; durationMs: number; waitMs: number | null; downloadMs: number | null;
  bodyBytes: number | null; transferredBytes: number | null;
};
export type Snapshot = {
  domain: string; page: string; platform: string; preview: boolean;
  generation: number | null; generationSource: string; versions: string[]; commonSources: string[];
  widgets: Widget[]; pictures: Picture[]; resources: Resource[]; requestCount: number;
  ajax: AjaxRequest[]; slowestJson: AjaxRequest | null; timings: Record<'ttfb' | 'dom' | 'load', number | null>; nodes: number; viewport: string;
  findings: Finding[]; captured: number; requestBufferPossiblyFull: boolean;
};
export function httpUrl(value: string, base?: string) {
  try {
    const url = new URL(value, base);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url;
  } catch { /* unsupported or incomplete address */ }
}

function under(host: string, domain: string) {
  return host === domain || host.endsWith('.' + domain);
}

export function sourceFor(url: URL, origin: string) {
  if (['insalescdn.com', 'insales-shop.ru'].some(domain => under(url.hostname, domain))) return 'CDN InSales';
  if (url.origin === origin) return 'Витрина';
  if (['mc.yandex.ru', 'metrika.yandex.ru', 'google-analytics.com', 'googletagmanager.com'].some(
    domain => under(url.hostname, domain),
  )) return 'Аналитика';
  return 'Сторонний домен';
}

export function commonVersion(value: string) {
  return httpUrl(value)?.pathname.match(/\/assets\/common-js\/common\.([\w-]+(?:\.[\w-]+)*)\.js$/)?.[1];
}

export function themeGeneration(shopConfig: string | null, explicit: string | null, modernWidgets: boolean, urls: string[]) {
  if (shopConfig) {
    try {
      const value: unknown = JSON.parse(shopConfig)?.theme_generation;
      if (value === 2 || value === 3 || value === 4) return { generation: value, generationSource: 'метаданные InSales' };
    } catch { /* Older storefronts can omit the metadata or have malformed HTML. */ }
  }
  if (explicit && /^[234]$/.test(explicit)) return { generation: Number(explicit), generationSource: 'метаданные темы' };
  if (modernWidgets) return { generation: 4, generationSource: 'по разметке виджетов' };
  if (urls.some(value => {
    const url = httpUrl(value);
    return url && sourceFor(url, '') === 'CDN InSales' && /^\/assets\/vue-ui\/vue\.ui\.[\w.-]+\.(?:js|css)$/.test(url.pathname);
  })) return { generation: 3, generationSource: 'вероятно, по InSales Vue UI' };
  return { generation: null, generationSource: '' };
}

export function isReportableVersion(value: string) {
  return /^v?\d+(?:\.\d+){0,4}$/.test(value);
}

export function duplicateResource(url: string, kind: 'script' | 'style', count: number): Finding {
  return {
    title: kind === 'style' ? 'Повторно подключена таблица стилей' : 'Повторно подключён скрипт',
    source: url + ' · ' + count,
    impact: kind === 'style' ? 'Повторное подключение CSS может влиять на порядок применения стилей.' :
      'Скрипт может выполняться несколько раз.',
    action: 'Сверить подключения в теме и интеграциях.',
  };
}

const safeSegments = new Set([
  'collection', 'product', 'page', 'blogs', 'cart', 'cart_items', 'cart_items.json',
  'cart_items_with_accessories', 'cart_items_with_accessories.json', 'checkout',
  'gocheckout', 'assets', 'common-js', 'served_assets', 'files', 'original',
]);

export function diagnosticUrl(value: string) {
  const url = httpUrl(value);
  if (!url) return '';
  const parts = url.pathname.split('/');
  const version = commonVersion(value);
  return url.origin + parts.map((part, index) => {
    if (!part || safeSegments.has(part)) return part;
    if (version && index === parts.length - 1 && isReportableVersion(version)) return part;
    const ext = part.match(/\.(js|css|jpg|jpeg|png|webp|avif|svg|gif|json)$/i)?.[0];
    return '…' + (ext ?? '');
  }).join('/');
}

export function identifyPage(path: string) {
  if (path.includes('/product/')) return 'Карточка товара';
  if (path.includes('/collection/')) return 'Коллекция';
  if (/^\/cart\/?$/.test(path)) return 'Корзина';
  if (/^\/(?:gocheckout|checkout|orders)(?:\/|$)/.test(path)) return 'Оформление заказа';
  if (path.startsWith('/page/')) return 'Страница';
  if (path.startsWith('/blogs/')) return 'Блог';
  return path === '/' ? 'Главная' : 'Другая страница';
}

export function knownBytes(entry: Pick<PerformanceResourceTiming, 'transferSize' | 'decodedBodySize'>) {
  return entry.transferSize > 0 || entry.decodedBodySize > 0 ? entry.transferSize : null;
}

export function formatBytes(value: number) {
  if (value < 1000) return value + ' Б';
  return new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(value >= 1e6 ? value / 1e6 : value / 1e3)
    + (value >= 1e6 ? ' МБ' : ' КБ');
}
