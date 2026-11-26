import { build } from 'esbuild';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';

const { name, version: firefoxVersion, chromeVersion, dependencies, optionalDependencies, peerDependencies } =
  JSON.parse(await readFile('package.json', 'utf8'));
if ([dependencies, optionalDependencies, peerDependencies].some(entries => Object.keys(entries ?? {}).length)) {
  throw new Error(`Runtime npm dependencies are not allowed in ${name}.`);
}
const homepage = 'https://github.com/VladimirIvanin/mysite-inspector';
const panel = await readFile('src/panel.html', 'utf8');
for (const firefox of [true, false]) {
  const outdir = firefox ? 'dist/firefox' : 'dist/chrome';
  const result = await build({
    entryPoints: ['background', 'inspect', 'panel'].map(name => 'src/' + name + '.ts'),
    outdir,
    bundle: true,
    target: firefox ? 'firefox142' : 'chrome120',
    define: { FIREFOX: JSON.stringify(firefox) },
    legalComments: 'none',
    metafile: true,
    write: false,
  });
  const dependencyInputs = Object.keys(result.metafile.inputs).filter(path => !/^src\/[\w/-]+\.ts$/.test(path));
  const externalImports = Object.values(result.metafile.outputs).flatMap(output => output.imports);
  if (dependencyInputs.length || externalImports.length) {
    throw new Error('Extension bundles must contain only local TypeScript modules: ' +
      [...dependencyInputs, ...externalImports.map(entry => entry.path)].join(', '));
  }
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  for (const file of result.outputFiles) await writeFile(file.path, file.contents);
  const manifest = {
    manifest_version: 3,
    content_security_policy: {
      extension_pages: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src https://cdn.insales-shop.ru; object-src 'none'; base-uri 'none';",
    },
    name,
    description: 'Диагностика страниц, ресурсов и времени загрузки',
    homepage_url: homepage,
    version: firefox ? firefoxVersion : chromeVersion,
    permissions: ['activeTab', 'scripting', 'clipboardWrite'],
    action: { default_title: name, default_icon: 'icon.png' },
    icons: { 96: 'icon.png' },
    ...(firefox ? {
      developer: { name: 'Vladimir Ivanin', url: homepage },
      background: { scripts: ['background.js'] },
      sidebar_action: {
        default_title: name, default_panel: 'panel.html', default_icon: 'icon.png',
        open_at_install: false,
      },
      browser_specific_settings: {
        gecko: {
          id: 'inspector@insales.tools',
          strict_min_version: '142.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
    } : {
      background: { service_worker: 'background.js' },
      side_panel: { default_path: 'panel.html' },
      minimum_chrome_version: '120',
    }),
  };
  if (!firefox) manifest.permissions.push('sidePanel');
  await writeFile(outdir + '/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  await writeFile(outdir + '/panel.html', firefox ? panel.replace(/<header data-chrome-only>[\s\S]*?<\/header>\r?\n/, '') : panel);
  for (const file of ['panel.css', 'icon.png']) await copyFile('src/' + file, outdir + '/' + file);
  await copyFile('LICENSE', outdir + '/LICENSE');
}
