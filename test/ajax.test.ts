import assert from 'node:assert/strict';
import test from 'node:test';
import { ajaxLimit, collectAjax, resolvePendingAjax, sortAjaxRows } from '../src/ajax.ts';

const origin = 'https://shop.test';
const fetchTiming = {
  name: origin + '/cart_items.json?token=private#fragment', initiatorType: 'fetch',
  startTime: 400, duration: 120, requestStart: 410, responseStart: 500, responseEnd: 520,
  encodedBodySize: 1024, decodedBodySize: 2048, transferSize: 1324, responseStatus: 200,
};

test('AJAX timeline shows individual requests and exposed phases without URL parameters', () => {
  const { requests: [xhr, fetch] } = collectAjax([
    fetchTiming,
    { ...fetchTiming, initiatorType: 'script' },
    { ...fetchTiming, initiatorType: 'xmlhttprequest', startTime: 600, responseStatus: 503 },
  ], origin);
  assert.equal(xhr.type, 'xmlhttprequest');
  assert.equal(xhr.status, 503);
  assert.deepEqual(fetch, {
    type: 'fetch', url: origin + '/cart_items.json', status: 200, startMs: 400, durationMs: 120,
    waitMs: 90, downloadMs: 20, bodyBytes: 1024, transferredBytes: 1324,
  });
});

test('zero-byte responses are distinct from cross-origin size restrictions', () => {
  const { requests: [cached, noContent, external] } = collectAjax([
    { ...fetchTiming, transferSize: 0 },
    { ...fetchTiming, encodedBodySize: 0, decodedBodySize: 0, transferSize: 300, responseStatus: 204 },
    { ...fetchTiming, name: 'https://external.test/api', requestStart: 0, responseStart: 0,
      encodedBodySize: 0, decodedBodySize: 0, transferSize: 0, responseStatus: 0 },
  ], origin);
  assert.equal(cached.transferredBytes, 0);
  assert.equal(noContent.bodyBytes, 0);
  assert.equal(noContent.transferredBytes, 300);
  assert.equal(external.durationMs, 120);
  assert.equal(external.waitMs, null);
  assert.equal(external.downloadMs, null);
  assert.equal(external.bodyBytes, null);
  assert.equal(external.transferredBytes, null);
});

test('only the latest AJAX entries are retained', () => {
  const { requests: rows } = collectAjax(Array.from({ length: ajaxLimit + 15 }, (_, startTime) => ({ ...fetchTiming, startTime })), origin);
  assert.equal(rows.length, ajaxLimit);
  assert.equal(rows[0].startMs, ajaxLimit + 14);
  assert.equal(rows.at(-1)?.startMs, 15);
});

test('slowest JSON uses MIME or the .json fallback and survives the display cap', () => {
  const slow = { ...fetchTiming, name: origin + '/catalog', startTime: 1, duration: 1300, contentType: 'application/problem+json' };
  const { requests, slowestJson } = collectAjax([
    slow,
    { ...fetchTiming, name: origin + '/error.json', duration: 9000, contentType: 'text/html' },
    ...Array.from({ length: ajaxLimit }, (_, n) => ({ ...fetchTiming, startTime: 100 + n })),
  ], origin);
  assert.equal(requests.length, ajaxLimit);
  assert.equal(requests.some(request => request.url.endsWith('/catalog')), false);
  assert.equal(slowestJson?.url, origin + '/catalog');
  assert.equal(slowestJson?.durationMs, 1300);
  assert.equal(collectAjax([fetchTiming], origin).slowestJson?.url, origin + '/cart_items.json');
});

test('a completed request clears one matching pending request, leaving concurrent requests', () => {
  const { requests } = collectAjax([fetchTiming], origin);
  const url = origin + '/cart_items.json';
  const pending = [
    { id: 1, url, type: 'fetch' as const, startMs: 399, startedAt: 1000 },
    { id: 2, url, type: 'fetch' as const, startMs: 420, startedAt: 1021 },
    { id: 3, url, type: 'xmlhttprequest' as const, startMs: 399, startedAt: 1000 },
  ];
  assert.deepEqual(resolvePendingAjax(pending, requests).map(request => request.id), [2, 3]);
  assert.equal(resolvePendingAjax(pending, [{ ...requests[0], startMs: 200 }]).length, 3);
});

test('AJAX sorting puts new requests first by default and unknown sizes last', () => {
  const { requests } = collectAjax([
    { ...fetchTiming, startTime: 100, duration: 2000, encodedBodySize: 0, decodedBodySize: 0, transferSize: 0, responseStatus: 0 },
    { ...fetchTiming, startTime: 200, duration: 100, encodedBodySize: 5000 },
    { ...fetchTiming, startTime: 300, duration: 300, encodedBodySize: 2000 },
  ], origin);
  const ongoing = { id: 1, url: origin + '/test', type: 'fetch' as const, startMs: 250, startedAt: 1000 };
  const rows = [...requests, ongoing];
  assert.deepEqual(sortAjaxRows(rows, 'newest', 1600).map(request => request.startMs), [300, 250, 200, 100]);
  assert.deepEqual(sortAjaxRows(rows, 'duration', 1600).map(request => request.startMs), [100, 250, 300, 200]);
  assert.deepEqual(sortAjaxRows(rows, 'size', 1600).map(request => request.startMs), [200, 300, 250, 100]);
});
