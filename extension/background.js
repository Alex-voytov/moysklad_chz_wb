// Фоновый service worker расширения.
//
// Всё сетевое общение с API МойСклад и Wildberries идёт отсюда, а не из
// content.js: запросы из content-скрипта (он выполняется "в мире" страницы
// online.moysklad.ru) подчиняются CORS-политике самой страницы, а запросы
// из фонового скрипта расширения - нет, если в manifest.json указаны
// соответствующие host_permissions. Поэтому content.js просто отправляет
// сюда сообщения (chrome.runtime.sendMessage), а этот файл делает реальный
// fetch и возвращает результат.

const MSK_BASE = "https://api.moysklad.ru/api/remap/1.2";
const WB_BASE = "https://marketplace-api.wildberries.ru";

async function getTokens() {
  const { mskToken, wbApiKey } = await chrome.storage.local.get([
    "mskToken",
    "wbApiKey",
  ]);
  return { mskToken: mskToken || "", wbApiKey: wbApiKey || "" };
}

function buildUrl(base, path, params) {
  let url = `${base}/${String(path).replace(/^\//, "")}`;
  if (params) {
    const qs = new URLSearchParams(
      Object.fromEntries(
        Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
      )
    ).toString();
    if (qs) url += `?${qs}`;
  }
  return url;
}

async function doFetch(url, options, { retries = 5, retryWaitMs = 1200 } = {}) {
  for (let attempt = 0; attempt < retries; attempt++) {
    let resp;
    try {
      resp = await fetch(url, options);
    } catch (e) {
      throw new Error(`Сетевая ошибка при обращении к ${url}: ${e.message}`);
    }
    if (resp.status === 429) {
      // X-Lognex-Retry-After (МойСклад) отдаётся в миллисекундах, а
      // стандартный Retry-After (Wildberries и другие) - в секундах.
      // Раньше оба значения использовались как миллисекунды напрямую, из-за
      // чего пауза для WB получалась в 1000 раз короче нужной и повтор почти
      // сразу же снова упирался в 429.
      const mskHeader = resp.headers.get("X-Lognex-Retry-After");
      const stdHeader = resp.headers.get("Retry-After");
      let waitMs = retryWaitMs;
      if (mskHeader) waitMs = parseFloat(mskHeader);
      else if (stdHeader) waitMs = parseFloat(stdHeader) * 1000;
      if (!Number.isFinite(waitMs)) waitMs = retryWaitMs;
      await new Promise((r) => setTimeout(r, Math.max(waitMs, 800)));
      continue;
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(
        `${options.method || "GET"} ${url} -> ${resp.status}: ${text.slice(0, 500)}`
      );
    }
    if (resp.status === 204) return {};
    const text = await resp.text();
    return text ? JSON.parse(text) : {};
  }
  throw new Error(`Превышен лимит запросов (429), повторы исчерпаны: ${url}`);
}

async function mskRequest(method, path, { params, body } = {}) {
  const { mskToken } = await getTokens();
  if (!mskToken) {
    throw new Error(
      "Не задан токен МойСклад. Откройте настройки расширения (значок в панели инструментов Chrome) и впишите токен."
    );
  }
  const url = buildUrl(MSK_BASE, path, params);
  return doFetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${mskToken}`,
      "Content-Type": "application/json",
      "Accept-Encoding": "gzip",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function wbRequest(method, path, { params, body } = {}) {
  const { wbApiKey } = await getTokens();
  if (!wbApiKey) {
    throw new Error(
      "Не задан токен Wildberries. Откройте настройки расширения (значок в панели инструментов Chrome) и впишите токен."
    );
  }
  const url = buildUrl(WB_BASE, path, params);
  return doFetch(url, {
    method,
    headers: {
      // Wildberries принимает токен как есть, без префикса "Bearer".
      Authorization: wbApiKey,
      "Content-Type": "application/json",
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      let result;
      switch (msg && msg.type) {
        case "MSK_REQUEST":
          result = await mskRequest(msg.method, msg.path, {
            params: msg.params,
            body: msg.body,
          });
          break;
        case "WB_REQUEST":
          result = await wbRequest(msg.method, msg.path, {
            params: msg.params,
            body: msg.body,
          });
          break;
        case "CHECK_TOKENS": {
          const t = await getTokens();
          result = { hasMsk: !!t.mskToken, hasWb: !!t.wbApiKey };
          break;
        }
        default:
          throw new Error("Неизвестный тип сообщения: " + (msg && msg.type));
      }
      sendResponse({ ok: true, data: result });
    } catch (e) {
      sendResponse({ ok: false, error: (e && e.message) || String(e) });
    }
  })();
  return true; // отвечаем асинхронно
});
