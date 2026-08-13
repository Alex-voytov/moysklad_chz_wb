<p align="center">
  <img src="extension/icons/icon128.png" width="96" height="96" alt="Логотип расширения">
</p>

<h1 align="center">Честный ЗНАК → Wildberries</h1>
<p align="center"><b>Кнопка прямо в Отгрузке МойСклад</b></p>

<p align="center">
  <img alt="Manifest V3" src="https://img.shields.io/badge/manifest-v3-6236ff">
  <img alt="Chrome" src="https://img.shields.io/badge/chrome-extension-4285F4?logo=googlechrome&logoColor=white">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-2e7d32">
</p>

Chrome-расширение добавляет плавающую кнопку **«Честный ЗНАК → WB»** прямо на
страницу Отгрузки в [МойСклад](https://online.moysklad.ru/). Открыли Отгрузку,
отсканировали коды маркировки как обычно → нажали кнопку → выбрали поставку
Wildberries → «Проверить» → «Отправить в Wildberries». Кабинет WB открывать
не нужно.

## Как это выглядит

1. Кнопка появляется внизу справа на странице конкретной Отгрузки.
2. Панель показывает номер/дату Отгрузки, список открытых поставок WB и
   диапазон дней для поиска заказов.
3. «Проверить» — сухой прогон: расклад по артикулам (сколько кодов доступно,
   сколько заказов ждёт код), ничего не отправляя.
4. «Отправить в Wildberries» — коды закрепляются за заказами методом
   `PUT /api/v3/orders/{id}/meta/sgtin`.

## Установка

1. `chrome://extensions` → включить **Режим разработчика**.
2. **Загрузить распакованное расширение** → указать папку [`extension/`](extension).
3. Открыть настройки расширения (значок в панели инструментов) и вписать
   токен МойСклад и токен Wildberries (категория доступа «Маркетплейс»).

Токены хранятся только локально в браузере (`chrome.storage.local`) и
никуда, кроме `api.moysklad.ru` и `marketplace-api.wildberries.ru`, не
отправляются.

Подробности — установка, принцип сопоставления кодов и заказов, известные
ограничения — в [`extension/README.md`](extension/README.md).

## Устройство проекта

```
extension/
├── manifest.json   — описание расширения (Manifest V3)
├── background.js   — фоновый скрипт: запросы к API МойСклад и Wildberries
├── content.js       — кнопка и панель на странице Отгрузки, вся логика отправки
├── content.css      — стили кнопки и панели
├── popup.html/js     — окно настроек токенов
└── icons/            — значки расширения
```

## Лицензия

[MIT](LICENSE)
