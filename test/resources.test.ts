import assert from 'node:assert/strict';
import test from 'node:test';
import { collectResources, describeBytes, fileSize, cdnAssetUrl, measureCdnFiles } from '../src/resources.ts';

const origin = 'https://store.test';
const cached = 'https://cdn.insales-shop.ru/r/example/image@webp';
const timed = origin + '/hero.png';
const domOnly = origin + '/card.jpg';
const blocked = 'https://cdn.insales-shop.ru/r/example/photo@jpg';
const broken = origin + '/404.jpg';
const imageTiming = (name: string, transferSize: number, encodedBodySize: number, responseStatus = 200) => ({
  name, initiatorType: 'link', startTime: 100, duration: 406.1, transferSize,
  encodedBodySize, decodedBodySize: encodedBodySize, responseStatus,
});

test('images seen in DOM and Resource Timing contribute one file per URL', () => {
  const resources = collectResources([
    imageTiming(cached, 0, 50500), imageTiming(timed, 10300, 10000),
    imageTiming(blocked, 0, 0, 0), imageTiming(broken, 300, 0, 404),
  ], new Map(), [cached, timed, domOnly, domOnly], origin);
  assert.equal(resources.length, 4);
  assert.deepEqual(resources.map(({ url, kind, bytes, bodyBytes, count }) => [url, kind, bytes, bodyBytes, count]), [
    [cached, 'image', 0, 50500, 1],
    [timed, 'image', 10300, 10000, 1],
    [blocked, 'image', null, null, 1],
    [domOnly, 'image', null, null, 0],
  ]);
  assert.match(describeBytes(resources, 'bodyBytes'), /Размер файлов 60,5 КБ · данные для 2 из 4/);
  assert.match(describeBytes(resources, 'bytes'), /Передано 10,3 КБ · данные для 2 из 4/);
});

test('cached image reports positive file size and zero transfer', () => {
  const resources = collectResources([imageTiming(cached, 0, 50500)], new Map(), [cached], origin);
  assert.match(describeBytes(resources, 'bodyBytes'), /50,5 КБ/);
  assert.match(describeBytes(resources, 'bytes'), /Передано 0 Б/);
});

test('repeated downloads sum transfer but count the latest reported file size once', () => {
  const resources = collectResources([imageTiming(timed, 10300, 10000), imageTiming(timed, 5300, 5000)], new Map(), [], origin);
  assert.equal(resources.length, 1);
  assert.equal(resources[0].bytes, 15600);
  assert.equal(resources[0].bodyBytes, 5000);
});

test('waterfall pairs the start time with the slowest occurrence', () => {
  const [resource] = collectResources([
    { ...imageTiming(timed, 10300, 10000), startTime: 20, duration: 120 },
    { ...imageTiming(timed, 5300, 5000), startTime: 160, duration: 260 },
    { ...imageTiming(timed, 0, 5000), startTime: 500, duration: 10 },
  ], new Map(), [], origin);
  assert.equal(resource.slowestStartMs, 160);
  assert.equal(resource.maximumMs, 260);
});

test('CDN checks accept only public image paths on the exact HTTPS host', () => {
  const imageCdnUrl = (url: string) => cdnAssetUrl({ url, kind: 'image' });
  const base = 'https://cdn.insales-shop.ru';
  const file = base + '/files/1/7649/24960481/original/Frame.png';
  assert.equal(imageCdnUrl(file + '#crop'), file);
  assert.equal(imageCdnUrl(base + '/r/HASH/rs:fit:500:500:1/q:85/plain/images/products/1/2/3/file.jpg@jpg'),
    base + '/r/HASH/rs:fit:500:500:1/q:85/plain/images/products/1/2/3/file.jpg@jpg');
  for (const blocked of [
    file + '?token=private',
    file.replace('cdn.insales-shop.ru', 'cdn.insales-shop.ru.example.com'),
    file.replace('https:', 'http:'),
    file.replace('https://', 'https://someone@'),
    base + '/r/HASH/rs:fit:500:500:1/plain/https://another-site.test/file.jpg',
    base + '/private/profile.png',
    base + '/files/1/2/3/original/%2Ffile.jpg',
  ]) assert.equal(imageCdnUrl(blocked), undefined);
});

test('CDN file size contributes to file totals and leaves transfer unknown', () => {
  const [file] = collectResources([], new Map(), [domOnly], origin);
  file.cdnBytes = 7720;
  assert.equal(fileSize(file), 7720);
  assert.equal(file.bytes, null);
  assert.match(describeBytes([file], 'bodyBytes'), /7,7 КБ.*оценку по CDN/);
  assert.match(describeBytes([file], 'bytes'), /Передано н\/д/);
});

test('script sizes count decoded bytes from known CDN paths without including them in page transfer', async t => {
  const base = 'https://cdn.insales-shop.ru';
  const common = base + '/assets/common-js/common.v2.28.2.js';
  const theme = base + '/assets/1/2/3/4/theme.mjs';
  const thirdParty = 'https://third-party.test/script.js';
  const other = base + '/api/script.js';
  const entries = [common, theme, thirdParty, other, theme + '?token=private'].map(name => ({
    ...imageTiming(name, 0, 0),
    initiatorType: 'script',
  }));
  const files = collectResources(entries, new Map(), [], origin);
  const request = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.method, 'GET');
    assert.equal(opts.credentials, 'omit');
    assert.equal(opts.redirect, 'error');
    return new Response(new Uint8Array(622829), {
      headers: { 'Content-Type': url === common ? 'text/javascript; charset=utf-8' : 'text/html' },
    });
  });
  const measured = await measureCdnFiles(files, new AbortController().signal);
  assert.deepEqual(request.mock.calls.map(call => call.arguments[0]), [common, theme]);
  assert.deepEqual(measured, { measured: 1, attempted: 2 });
  assert.equal(fileSize(files[0]), 622829);
  assert.equal(files[0].bytes, null);
  assert.equal(fileSize(files[1]), undefined);
});

test('decoded script size from the browser takes priority', () => {
  const [file] = collectResources([{ ...imageTiming(origin + '/script.js', 3300, 3000),
    initiatorType: 'script', decodedBodySize: 10000 }], new Map(), [], origin);
  assert.equal(fileSize(file), 10000);
  assert.match(describeBytes([file], 'bodyBytes'), /Размер JS после распаковки 10 КБ/);
});
