import { diagnosticUrl, isReportableVersion, type Snapshot } from './model.ts';
import { describeBytes } from './resources.ts';

function cleanFindingSource(source: string) {
  return source.replace(/https?:\/\/[^\s]+/g, value => diagnosticUrl(value) || 'Адрес скрыт');
}

function safeVersions(versions: string[]) {
  return versions.filter(isReportableVersion);
}

export function summary(snapshot: Snapshot) {
  const { ttfb, dom, load } = snapshot.timings;
  const images = snapshot.resources.filter(resource => resource.kind === 'image');
  const time = (value: number | null) => value === null ? 'н/д' : value + ' мс';
  return [
    'mysite-inspector · ' + snapshot.domain,
    snapshot.page + (snapshot.preview ? ' · предпросмотр' : '') + ' · ' + snapshot.platform,
    'Поколение темы: ' + (snapshot.generation ?? 'н/д') + (snapshot.generationSource ? ' (' + snapshot.generationSource + ')' : ''),
    'Common JS: ' + (safeVersions(snapshot.versions).join(', ') || 'н/д') + ' · ' + snapshot.commonSources.map(diagnosticUrl).join(', '),
    'Виджеты: ' + (snapshot.widgets.length || 'н/д') + ' · кастомных распознано: ' + snapshot.widgets.filter(widget => widget.origin === 'custom').length,
    'Изображения: ' + snapshot.pictures.length + ' элементов · файлов: ' + images.length,
    describeBytes(images, 'bodyBytes') + ' · ' + describeBytes(images, 'bytes'),
    'TTFB ' + time(ttfb) + ' · DOMContentLoaded ' + time(dom) + ' · load ' + time(load),
    'AJAX в снимке: ' + snapshot.ajax.length,
    'Элементы DOM: ' + snapshot.nodes,
    'Окно ' + snapshot.viewport + ' · ' + new Date(snapshot.captured).toLocaleString('ru-RU'),
    ...snapshot.findings.slice(0, 10).map(problem => problem.title + ' · ' + cleanFindingSource(problem.source) + '\n' + problem.impact + ' ' + problem.action),
  ].join('\n');
}

export function exportReport(snapshot: Snapshot, browser: string) {
  const clean = (data: Snapshot) => ({
    domain: data.domain, page: data.page, platform: data.platform, preview: data.preview,
    generation: data.generation, generationSource: data.generationSource,
    versions: safeVersions(data.versions),
    commonSources: data.commonSources.map(diagnosticUrl),
    widgets: data.widgets.map(({ key, origin, type, nodes, images }) => ({
      key, origin, type: type?.startsWith('system_') ? type : null, nodes, images,
    })),
    images: data.pictures.map(image => ({ ...image, url: diagnosticUrl(image.url) })),
    resources: data.resources.map(resource => ({ ...resource, url: diagnosticUrl(resource.url) })),
    slowestJson: data.slowestJson ? { ...data.slowestJson, url: diagnosticUrl(data.slowestJson.url) } : null,
    ajax: data.ajax.map(request => ({ ...request, url: diagnosticUrl(request.url) })),
    timings: data.timings, viewport: data.viewport, captured: data.captured, nodes: data.nodes,
    requestCount: data.requestCount, requestBufferPossiblyFull: data.requestBufferPossiblyFull,
    findings: data.findings.map(finding => ({ ...finding, source: cleanFindingSource(finding.source) })),
  });
  return {
    schemaVersion: 1, browser, snapshot: clean(snapshot),
  };
}
