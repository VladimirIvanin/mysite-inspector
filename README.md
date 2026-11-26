# mysite-inspector

[English](#english) · [Русский](#русский)

## English

A browser sidebar for diagnosing storefronts. Inspect the theme, widgets and DOM size, find large or slow resources, and follow fetch/XHR requests as they happen.

[Firefox Add-ons](https://addons.mozilla.org/ru/firefox/addon/mysite-inspector/) · Pending Mozilla review

- See navigation timings and the slowest requests. File sizes and network transfer are shown separately when available.
- Inspect AJAX timings and response sizes. Optionally preview same-site JSON responses in the panel. Response bodies stay in the panel and are excluded from reports.
- Copy a support summary or download a redacted JSON report.

The extension runs locally with no runtime dependencies. For missing file sizes, it can check public InSales CDN resources without cookies. Supported browsers are Firefox 142+ and Chrome 120+.

## Русский

Боковая панель для диагностики витрин. Показывает тему, виджеты и размер DOM, помогает найти тяжёлые и медленные ресурсы и отслеживает fetch/XHR в реальном времени.

[Firefox Add-ons](https://addons.mozilla.org/ru/firefox/addon/mysite-inspector/) · Дополнение на проверке Mozilla

- Тайминги загрузки и список самых медленных запросов. Размер файла и объём передачи показаны отдельно, когда доступны данные.
- Тайминги и размеры ответов AJAX. Можно включить просмотр JSON-ответов с того же сайта. Они хранятся в панели и не попадают в отчёты.
- Краткий отчёт для поддержки и JSON с очищенными диагностическими данными.

Расширение работает локально без зависимостей во время работы. Для уточнения размеров оно может проверять публичные файлы CDN InSales без cookies. Поддерживаются Firefox 142+ и Chrome 120+.

## Build and install / Сборка и установка

```sh
npm ci
npm run check
npm test
npm run build
npm run lint:firefox
npm run package:firefox
```

- **Firefox.** Open `about:debugging#/runtime/this-firefox`, select **Load Temporary Add-on**, and open `dist/firefox/manifest.json` or the Firefox ZIP in `artifacts`. Temporary add-ons are removed when Firefox restarts.
- **Chrome.** Open `chrome://extensions`, enable **Developer mode**, and load `dist/chrome` as an unpacked extension.

## License / Лицензия

[MIT](LICENSE)
