import assert from 'node:assert/strict';
import test from 'node:test';
import { commonVersion, diagnosticUrl, duplicateResource, identifyPage, knownBytes, sourceFor, themeGeneration } from '../src/model.ts';

test('Common JS matches the platform asset URL with an optional query', () => {
  assert.equal(commonVersion('https://cdn.insales-shop.ru/assets/common-js/common.4.1.2.js?v=1'), '4.1.2');
  assert.equal(commonVersion('https://store.test/scripts/common.4.1.2.js'), undefined);
  assert.equal(sourceFor(new URL('https://cdn.insales-shop.ru/file'), 'https://store.test'), 'CDN InSales');
  assert.equal(sourceFor(new URL('https://cdn.insales-shop.ru.example/file'), 'https://store.test'), 'Сторонний домен');
  assert.equal(identifyPage('/collection/example/product/example'), 'Карточка товара');
});

test('unknown transfer and a cache hit have different reported sizes', () => {
  assert.equal(knownBytes({ transferSize: 0, decodedBodySize: 0 }), null);
  assert.equal(knownBytes({ transferSize: 0, decodedBodySize: 319 }), 0);
  assert.equal(knownBytes({ transferSize: 128, decodedBodySize: 319 }), 128);
});

test('diagnostic URL preserves meaningful routes and redacts user content', () => {
  assert.equal(diagnosticUrl('https://secret:pwd@store.test/collection/my-name/product/private?token=secret#name'),
    'https://store.test/collection/…/product/…');
  assert.equal(diagnosticUrl('https://store.test/cart_items.json?email=user@test.example'), 'https://store.test/cart_items.json');
  assert.equal(diagnosticUrl('https://store.test/private-file.jpg'), 'https://store.test/….jpg');
  assert.equal(diagnosticUrl('data:image/png;base64,SENSITIVE'), '');
});

test('snapshot reports redact private parts of addresses', async () => {
  const { exportReport, summary } = await import('../src/report.ts');
  const base = 'https://store.test/';
  const privateUrl = base + 'product/private-name?token=private-token';
  const snapshot: import('../src/model.ts').Snapshot = {
    domain: 'store.test', page: 'Карточка товара',
    platform: 'InSales', preview: false, generation: 4, generationSource: 'разметка', versions: ['v4.2', 'private-key'],
    commonSources: [], widgets: [{ key: 'w0', origin: 'custom', type: 'private-widget', nodes: 12, images: 2 }], pictures: [], resources: [], ajax: [], slowestJson: null, requestCount: 0,
    timings: { ttfb: 4, dom: 12, load: 15 }, nodes: 2, viewport: '320 × 800', captured: 25, requestBufferPossiblyFull: false,
    findings: [{ title: 'Сбой', source: privateUrl, impact: 'Влияние', action: 'Проверка' }],
  };
  const report = JSON.stringify(exportReport(snapshot, 'Firefox'));
  assert.doesNotMatch(report, /private-/);
  assert.doesNotMatch(summary(snapshot), /private-/);
  assert.match(report, /Сбой/);
  assert.match(report, /v4\.2/);
  assert.match(summary(snapshot), /Элементы DOM: 2/);
});

test('shop-config gives the published generation independently of Common JS and Vue', () => {
  const vue = 'https://cdn.insales-shop.ru/assets/vue-ui/vue.ui.v1.19.25.js';
  assert.equal(themeGeneration('{"theme_generation":3,"vue_ui_version":null}', null, false, [vue]).generation, 3);
  assert.equal(themeGeneration('{"theme_generation":2}', null, false, []).generation, 2);
  assert.equal(themeGeneration('{"theme_generation":4}', null, false, [vue]).generation, 4);
  assert.equal(themeGeneration('invalid', null, true, [vue]).generation, 4);
  assert.match(themeGeneration(null, null, false, [vue]).generationSource, /вероятно/);
  assert.equal(themeGeneration(null, null, false, ['https://third-party.test/vue.js']).generation, null);
  assert.equal(themeGeneration(null, null, false, []).generation, null);
});

test('duplicate stylesheet gets a CSS-specific explanation', () => {
  const css = duplicateResource('https://cdn.insales-shop.ru/assets/font/stylesheet.css', 'style', 2);
  assert.match(css.title, /таблица стилей/);
  assert.match(css.impact, /CSS/);
  assert.doesNotMatch(css.impact, /Скрипт/);
  assert.match(duplicateResource('https://shop.test/theme.js', 'script', 2).impact, /Скрипт/);
});

test('platform Common JS versions with a v prefix are preserved in a redacted address', () => {
  assert.equal(diagnosticUrl('https://cdn.insales-shop.ru/assets/common-js/common.v2.28.1.js?token=private'),
    'https://cdn.insales-shop.ru/assets/common-js/common.v2.28.1.js');
});
