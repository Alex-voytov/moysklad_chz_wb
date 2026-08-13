// Кнопка "Честный ЗНАК -> Wildberries" внутри страницы Отгрузки МойСклад.
//
// МойСклад - это одностраничное приложение (GWT), поэтому мы не пытаемся
// встроить свою кнопку внутрь их панели инструментов (её внутренняя
// разметка может измениться с любым обновлением МойСклад и наш узел рискует
// быть стёрт при перерисовке). Вместо этого мы добавляем свою плавающую
// кнопку прямо в <body> страницы - это не зависит от внутренностей GWT и
// появляется только тогда, когда открыт документ "Отгрузка"
// (#demand/edit?id=...).

(() => {
  const FAB_ID = "czwb-fab";
  const PANEL_ID = "czwb-panel";

  let currentDocId = null;
  let busy = false;

  // ------------------------------------------------------------- утилиты

  function sendMsg(msg) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          if (!resp) {
            reject(new Error("Нет ответа от фонового скрипта расширения"));
            return;
          }
          if (!resp.ok) {
            reject(new Error(resp.error));
            return;
          }
          resolve(resp.data);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  function msk(method, path, opts) {
    return sendMsg({ type: "MSK_REQUEST", method, path, ...(opts || {}) });
  }
  function wbApi(method, path, opts) {
    return sendMsg({ type: "WB_REQUEST", method, path, ...(opts || {}) });
  }

  function getCurrentDemandId() {
    const m = location.hash.match(/^#demand\/edit\?id=([0-9a-fA-F-]{36})/);
    return m ? m[1] : null;
  }

  // ------------------------------------------------------------ МойСклад

  async function getMskCodesByArticle(docId, log) {
    const positions = [];
    let offset = 0;
    while (true) {
      const data = await msk("GET", `entity/demand/${docId}/positions`, {
        params: { limit: 100, offset, expand: "assortment" },
      });
      const rows = data.rows || [];
      positions.push(...rows);
      if (rows.length < 100) break;
      offset += 100;
    }
    if (log) log(`  Позиций в документе: ${positions.length}`);
    const byArticle = {};
    for (const pos of positions) {
      const assortment = pos.assortment || {};
      const article = assortment.article;
      const codes = [];
      let tcOffset = 0;
      while (true) {
        const tcData = await msk(
          "GET",
          `entity/demand/${docId}/positions/${pos.id}/trackingCodes`,
          { params: { limit: 100, offset: tcOffset } }
        );
        const tcRows = tcData.rows || [];
        codes.push(...tcRows);
        if (tcRows.length < 100) break;
        tcOffset += 100;
      }
      if (log) {
        log(
          `  • ${assortment.name || pos.id}: артикул=${
            article || "ПУСТО (не заполнен в МойСклад)"
          }, кодов маркировки на позиции=${codes.length}`
        );
      }
      if (!article) continue;
      for (const c of codes) {
        (byArticle[article] = byArticle[article] || []).push({
          cis: c.cis,
          positionId: pos.id,
          productName: assortment.name || "?",
        });
      }
    }
    return byArticle;
  }

  async function loadDocInfo(docId) {
    const doc = await msk("GET", `entity/demand/${docId}`, {
      params: { expand: "agent,state" },
    });
    return {
      number: doc.name,
      moment: doc.moment,
      agentName: (doc.agent || {}).name || "",
      stateName: (doc.state || {}).name || "",
    };
  }

  // ---------------------------------------------------------- Wildberries

  async function loadActiveSupplies() {
    const supplies = [];
    let next = 0;
    while (true) {
      const data = await wbApi("GET", "api/v3/supplies", {
        params: { limit: 1000, next },
      });
      const batch = data.supplies || [];
      supplies.push(...batch);
      const newNext = data.next || 0;
      if (!batch.length || newNext === next || newNext === 0) break;
      next = newNext;
    }
    return supplies
      .filter((s) => !s.done)
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  }

  // ВАЖНО: поля requiredMeta/optionalMeta из /api/v3/orders (общий список
  // заказов) на практике оказались пустыми для заказов, уже добавленных в
  // поставку - хотя по документации WB именно они должны показывать,
  // нужен ли заказу sgtin. Поэтому статус "ждёт код или нет" мы проверяем
  // через отдельный, проверенный вручную эндпоинт
  // POST /api/marketplace/v3/orders/meta - он для каждого заказа
  // возвращает metaDetails с ключом "sgtin" и его текущим значением
  // (пусто - код ещё не проставлен; decision "sgtinIntroduced" и заполненное
  // значение - код уже есть).
  async function getSgtinMetaByOrderId(orderIds, log) {
    const idsArr = Array.from(orderIds);
    const result = new Map();
    const chunkSize = 100;
    for (let i = 0; i < idsArr.length; i += chunkSize) {
      const chunk = idsArr.slice(i, i + chunkSize);
      const data = await wbApi("POST", "api/marketplace/v3/orders/meta", {
        body: { orders: chunk },
      });
      for (const o of data.orders || []) {
        const metaDetails = o.metaDetails || [];
        const sgtinDetail = metaDetails.find((m) => m.key === "sgtin");
        const sgtinValue = o.meta && o.meta.sgtin && o.meta.sgtin.value;
        const hasValue = Array.isArray(sgtinValue)
          ? sgtinValue.length > 0
          : !!sgtinValue;
        result.set(o.id, { supportsSgtin: !!sgtinDetail, hasValue });
      }
    }
    if (log) {
      log(`  Получен статус метки Честный ЗНАК для ${result.size} заказов`);
    }
    return result;
  }

  async function getWbOrdersByArticle(supplyId, daysBack, log) {
    const orderIdsData = await wbApi(
      "GET",
      `api/marketplace/v3/supplies/${supplyId}/order-ids`
    );
    const orderIds = new Set(orderIdsData.orderIds || []);
    if (log) log(`  Заказов закреплено за поставкой (order-ids): ${orderIds.size}`);
    if (orderIds.size === 0) return {};

    const dateFrom = Math.floor(Date.now() / 1000) - daysBack * 86400;
    const orders = [];
    let next = 0;
    while (true) {
      const data = await wbApi("GET", "api/v3/orders", {
        params: { limit: 1000, next, dateFrom },
      });
      const batch = data.orders || [];
      orders.push(...batch);
      const newNext = data.next || 0;
      if (!batch.length || newNext === next || newNext === 0) break;
      next = newNext;
    }
    if (log) {
      log(
        `  Заказов получено из WB (/api/v3/orders) за последние ${daysBack} дн.: ${orders.length}`
      );
    }

    const inSupply = orders.filter((o) => orderIds.has(o.id));
    if (log) log(`  Из них входит в текущую поставку: ${inSupply.length}`);

    const metaById = await getSgtinMetaByOrderId(
      inSupply.map((o) => o.id),
      log
    );

    const byArticle = {};
    let needSgtin = 0;
    for (const o of inSupply) {
      const meta = metaById.get(o.id);
      const needs = !!(meta && meta.supportsSgtin && !meta.hasValue);
      if (log) {
        let statusText;
        if (!meta) statusText = "не удалось получить статус метки";
        else if (!meta.supportsSgtin) statusText = "метка не требуется для этого товара";
        else if (meta.hasValue) statusText = "код уже проставлен";
        else statusText = "ждёт код";
        log(`    заказ ${o.id}: артикул=${o.article || "ПУСТО"} - ${statusText}`);
      }
      if (!needs) continue;
      needSgtin++;
      const article = o.article;
      if (!article) continue;
      (byArticle[article] = byArticle[article] || []).push(o);
    }
    if (log) log(`  Из них ждут код маркировки: ${needSgtin}`);
    return byArticle;
  }

  // ------------------------------------------------------------- состояние
  //
  // Запоминаем в chrome.storage.local (в этом браузере), какие заказы WB уже
  // получили код в паре "эта Отгрузка + эта поставка" - чтобы при повторном
  // нажатии (например, после досканирования) не пытаться занять их снова.

  function stateKey(docId, supplyId) {
    return `czwb_state_${docId}_${supplyId}`;
  }

  async function loadState(docId, supplyId) {
    const key = stateKey(docId, supplyId);
    const data = await chrome.storage.local.get([key]);
    return data[key] || { sent: {} };
  }

  async function saveState(docId, supplyId, state) {
    await chrome.storage.local.set({ [stateKey(docId, supplyId)]: state });
  }

  // Один и тот же код Честного ЗНАКа не должен уйти дважды, даже если одна
  // Отгрузка отправляется несколькими поставками WB - поэтому список
  // использованных cis хранится отдельно на весь докумен Отгрузки, а не
  // только на пару "Отгрузка + поставка" (как state.sent выше).
  function usedCisKey(docId) {
    return `czwb_used_cis_${docId}`;
  }

  async function loadUsedCis(docId) {
    const key = usedCisKey(docId);
    const data = await chrome.storage.local.get([key]);
    return new Set(data[key] || []);
  }

  async function saveUsedCis(docId, usedCis) {
    await chrome.storage.local.set({ [usedCisKey(docId)]: Array.from(usedCis) });
  }

  // ------------------------------------------------------------- основное

  async function runPush(docId, supplyId, { dryRun, daysBack, log }) {
    const state = await loadState(docId, supplyId);
    const alreadySentOrders = new Set(Object.keys(state.sent).map(Number));
    const usedCis = await loadUsedCis(docId);
    // Объединяем с cis из state.sent на случай данных, сохранённых до
    // появления сквозного списка usedCis.
    for (const v of Object.values(state.sent)) usedCis.add(v.cis);
    const alreadyUsedCis = usedCis;

    log("Читаю коды маркировки, уже проставленные в Отгрузке...");
    const codesByArticle = await getMskCodesByArticle(docId, log);
    for (const article of Object.keys(codesByArticle)) {
      codesByArticle[article] = codesByArticle[article].filter(
        (c) => !alreadyUsedCis.has(c.cis)
      );
    }
    const totalCodes = Object.values(codesByArticle).reduce(
      (s, a) => s + a.length,
      0
    );
    log(
      `Доступно неиспользованных кодов: ${totalCodes} по ${
        Object.keys(codesByArticle).length
      } артикулам`
    );

    log(`Читаю сборочные задания поставки ${supplyId}...`);
    const ordersByArticle = await getWbOrdersByArticle(supplyId, daysBack, log);
    for (const article of Object.keys(ordersByArticle)) {
      ordersByArticle[article] = ordersByArticle[article].filter(
        (o) => !alreadySentOrders.has(o.id)
      );
    }
    const totalOrders = Object.values(ordersByArticle).reduce(
      (s, a) => s + a.length,
      0
    );
    log(
      `Заказов, ожидающих код маркировки: ${totalOrders} по ${
        Object.keys(ordersByArticle).length
      } артикулам`
    );

    const allArticles = Array.from(
      new Set([...Object.keys(codesByArticle), ...Object.keys(ordersByArticle)])
    ).sort();

    const reportRows = [];
    for (const article of allArticles) {
      const codes = codesByArticle[article] || [];
      const orders = ordersByArticle[article] || [];
      const productName = (codes[0] && codes[0].productName) || "";
      const nPairs = Math.min(codes.length, orders.length);
      let sent = 0;

      for (let i = 0; i < nPairs; i++) {
        const order = orders[i];
        const code = codes[i];
        if (dryRun) {
          sent++;
          continue;
        }
        try {
          await wbApi("PUT", `api/v3/orders/${order.id}/meta/sgtin`, {
            body: { sgtins: [code.cis] },
          });
          state.sent[String(order.id)] = {
            cis: code.cis,
            article,
            sentAt: Date.now(),
          };
          usedCis.add(code.cis);
          await saveState(docId, supplyId, state);
          await saveUsedCis(docId, usedCis);
          sent++;
        } catch (e) {
          log(`ОШИБКА: заказ ${order.id} (артикул ${article}): ${e.message}`);
        }
      }

      const leftoverCodes = codes.length - nPairs;
      const shortage = orders.length - nPairs;
      reportRows.push({
        article,
        productName,
        ordersPending: orders.length,
        codesAvailable: codes.length,
        sent,
        leftoverCodes,
        shortage,
      });

      const bits = [];
      if (sent) bits.push(`отправлено ${sent}`);
      if (leftoverCodes) bits.push(`осталось кодов про запас ${leftoverCodes}`);
      if (shortage) bits.push(`не хватает кодов на ${shortage} заказ(ов)`);
      log(
        `${dryRun ? "[проверка] " : ""}${article} (${productName}): ${
          bits.join(", ") || "нечего делать"
        }`
      );
    }

    return reportRows;
  }

  // ------------------------------------------------------------------- UI

  function buildPanel() {
    const panel = document.createElement("div");
    panel.id = PANEL_ID;
    panel.className = "hidden";
    panel.innerHTML = `
      <div id="czwb-panel-header">
        <span>Честный ЗНАК → Wildberries</span>
        <span class="czwb-close" title="Закрыть">×</span>
      </div>
      <div id="czwb-panel-body">
        <div id="czwb-doc-info">Загружаю данные Отгрузки...</div>

        <label>Поставка Wildberries</label>
        <select id="czwb-supply-select"><option value="">Загрузка списка...</option></select>

        <label>За сколько дней смотреть заказы WB</label>
        <input id="czwb-days" type="number" min="1" max="90" value="30">

        <div class="czwb-row">
          <button id="czwb-refresh" class="czwb-btn-secondary">Обновить поставки</button>
          <button id="czwb-check" class="czwb-btn-primary">Проверить</button>
        </div>

        <div id="czwb-confirm">
          Точно отправить коды в Wildberries по-настоящему?
          <div class="czwb-row">
            <button id="czwb-confirm-no" class="czwb-btn-secondary">Отмена</button>
            <button id="czwb-confirm-yes" class="czwb-btn-success">Да, отправить</button>
          </div>
        </div>

        <div class="czwb-row">
          <button id="czwb-send" class="czwb-btn-success" disabled>Отправить в Wildberries</button>
        </div>

        <div id="czwb-log"></div>

        <details style="margin-top:10px; color:#555;">
          <summary style="cursor:pointer;">Важно знать</summary>
          <div style="margin-top:6px; line-height:1.4;">
            Сопоставление товара идёт по артикулу (МойСклад «Артикул» =
            «article» в заказе WB). Один заказ WB = 1 единица товара, поэтому
            нужен ровно 1 код на 1 заказ - лишние коды останутся про запас до
            следующей отправки. Уже отправленные коды запоминаются (в этом
            браузере) на весь документ Отгрузки - даже если её отгружают
            несколькими поставками WB, один и тот же код не уйдёт дважды.
            Занятые заказы запоминаются отдельно на каждую поставку.
          </div>
        </details>
      </div>
    `;
    document.body.appendChild(panel);

    panel.querySelector(".czwb-close").addEventListener("click", () => {
      panel.classList.add("hidden");
    });
    panel
      .querySelector("#czwb-refresh")
      .addEventListener("click", () => populateSupplies(panel));
    panel
      .querySelector("#czwb-supply-select")
      .addEventListener("change", () => resetForNewCheck(panel));
    panel
      .querySelector("#czwb-days")
      .addEventListener("input", () => resetForNewCheck(panel));
    panel
      .querySelector("#czwb-check")
      .addEventListener("click", () => handleCheck(panel));
    panel.querySelector("#czwb-send").addEventListener("click", () => {
      panel.querySelector("#czwb-confirm").style.display = "block";
    });
    panel.querySelector("#czwb-confirm-no").addEventListener("click", () => {
      panel.querySelector("#czwb-confirm").style.display = "none";
    });
    panel.querySelector("#czwb-confirm-yes").addEventListener("click", () => {
      panel.querySelector("#czwb-confirm").style.display = "none";
      handleSend(panel);
    });

    return panel;
  }

  function getPanel() {
    return document.getElementById(PANEL_ID) || buildPanel();
  }

  function logTo(panel, text) {
    const logEl = panel.querySelector("#czwb-log");
    logEl.style.display = "block";
    logEl.textContent += text + "\n";
    logEl.scrollTop = logEl.scrollHeight;
  }

  function clearLog(panel) {
    panel.querySelector("#czwb-log").textContent = "";
  }

  // Сбрасывает результат предыдущей "Проверки" - вызывается при смене
  // поставки, диапазона дней или самой Отгрузки, чтобы нельзя было нажать
  // "Отправить" по результатам проверки, сделанной для другого контекста.
  function resetForNewCheck(panel) {
    panel.querySelector("#czwb-send").disabled = true;
    panel.querySelector("#czwb-confirm").style.display = "none";
    clearLog(panel);
  }

  function setBusy(panel, isBusy) {
    busy = isBusy;
    panel.querySelector("#czwb-check").disabled = isBusy;
    panel.querySelector("#czwb-refresh").disabled = isBusy;
    if (isBusy) panel.querySelector("#czwb-send").disabled = true;
  }

  async function populateDocInfo(panel, docId) {
    const infoEl = panel.querySelector("#czwb-doc-info");
    try {
      const info = await loadDocInfo(docId);
      const dateStr = (info.moment || "").slice(0, 10);
      infoEl.textContent = `Отгрузка № ${info.number} от ${dateStr} · ${
        info.agentName
      }${info.stateName ? " · " + info.stateName : ""}`;
    } catch (e) {
      infoEl.textContent = `Не удалось получить данные Отгрузки: ${e.message}`;
    }
  }

  async function populateSupplies(panel) {
    resetForNewCheck(panel);
    const select = panel.querySelector("#czwb-supply-select");
    select.innerHTML = `<option value="">Загрузка...</option>`;
    try {
      const supplies = await loadActiveSupplies();
      if (!supplies.length) {
        select.innerHTML = `<option value="">Нет открытых поставок</option>`;
        return;
      }
      select.innerHTML = "";
      for (const s of supplies) {
        const opt = document.createElement("option");
        opt.value = s.id;
        const created = (s.createdAt || "").slice(0, 10);
        opt.textContent = `${s.id}${created ? "  ·  " + created : ""}${
          s.name ? "  ·  " + s.name : ""
        }`;
        select.appendChild(opt);
      }
    } catch (e) {
      select.innerHTML = `<option value="">Ошибка загрузки</option>`;
      logTo(panel, `Не удалось загрузить список поставок: ${e.message}`);
    }
  }

  async function handleCheck(panel) {
    if (busy) return;
    const docId = currentDocId;
    const supplyId = panel.querySelector("#czwb-supply-select").value;
    const daysBack =
      parseInt(panel.querySelector("#czwb-days").value, 10) || 30;
    if (!supplyId) {
      logTo(panel, "Сначала выберите поставку Wildberries из списка выше.");
      return;
    }
    clearLog(panel);
    setBusy(panel, true);
    try {
      await runPush(docId, supplyId, {
        dryRun: true,
        daysBack,
        log: (t) => logTo(panel, t),
      });
      logTo(panel, "\nПроверка завершена. Ничего не отправлено.");
      panel.querySelector("#czwb-send").disabled = false;
    } catch (e) {
      logTo(panel, `ОШИБКА: ${e.message}`);
    } finally {
      setBusy(panel, false);
    }
  }

  async function handleSend(panel) {
    if (busy) return;
    const docId = currentDocId;
    const supplyId = panel.querySelector("#czwb-supply-select").value;
    const daysBack =
      parseInt(panel.querySelector("#czwb-days").value, 10) || 30;
    if (!supplyId) {
      logTo(panel, "Сначала выберите поставку Wildberries из списка выше.");
      return;
    }
    clearLog(panel);
    setBusy(panel, true);
    try {
      const rows = await runPush(docId, supplyId, {
        dryRun: false,
        daysBack,
        log: (t) => logTo(panel, t),
      });
      const totalSent = rows.reduce((s, r) => s + r.sent, 0);
      const totalShortage = rows.reduce((s, r) => s + r.shortage, 0);
      logTo(
        panel,
        `\nГотово. Отправлено кодов: ${totalSent}. Заказов без кода (не хватило сканов): ${totalShortage}.`
      );
    } catch (e) {
      logTo(panel, `ОШИБКА: ${e.message}`);
    } finally {
      setBusy(panel, false);
    }
  }

  // ---------------------------------------------------------- монтирование

  function mountFab() {
    if (document.getElementById(FAB_ID)) return;
    const fab = document.createElement("button");
    fab.id = FAB_ID;
    fab.type = "button";
    fab.textContent = "Честный ЗНАК → WB";
    fab.addEventListener("click", async () => {
      const panel = getPanel();
      panel.classList.toggle("hidden");
      if (!panel.classList.contains("hidden")) {
        await populateDocInfo(panel, currentDocId);
        if (!panel.dataset.suppliesLoaded) {
          panel.dataset.suppliesLoaded = "1";
          populateSupplies(panel);
        }
      }
    });
    document.body.appendChild(fab);
  }

  function unmountFab() {
    const fab = document.getElementById(FAB_ID);
    if (fab) fab.remove();
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.remove();
  }

  function checkRoute() {
    const id = getCurrentDemandId();
    if (id === currentDocId) return;
    currentDocId = id;
    if (id) {
      mountFab();
      // Если панель уже открыта и мы переключились на другую Отгрузку без
      // её закрытия (SPA-навигация без ухода со страницы) - обновляем шапку
      // и сбрасываем результат предыдущей проверки, чтобы не отправить
      // коды не в ту Отгрузку/поставку по старым данным на экране.
      const panel = document.getElementById(PANEL_ID);
      if (panel && !panel.classList.contains("hidden")) {
        resetForNewCheck(panel);
        populateDocInfo(panel, id);
      }
    } else {
      unmountFab();
    }
  }

  window.addEventListener("hashchange", checkRoute);
  // МойСклад - GWT-приложение и не всегда генерирует стандартное событие
  // hashchange при внутренней навигации, поэтому дополнительно подстраховываемся
  // редким опросом URL - это дёшево и не влияет на страницу.
  setInterval(checkRoute, 1000);
  checkRoute();
})();
