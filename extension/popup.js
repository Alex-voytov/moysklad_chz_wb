const mskInput = document.getElementById("msk");
const wbInput = document.getElementById("wb");
const statusEl = document.getElementById("status");

chrome.storage.local.get(["mskToken", "wbApiKey"], (data) => {
  if (data.mskToken) mskInput.value = data.mskToken;
  if (data.wbApiKey) wbInput.value = data.wbApiKey;
});

document.getElementById("save").addEventListener("click", () => {
  const mskToken = mskInput.value.trim();
  const wbApiKey = wbInput.value.trim();
  chrome.storage.local.set({ mskToken, wbApiKey }, () => {
    statusEl.textContent =
      "Сохранено. Откройте (или обновите) страницу Отгрузки в МойСклад.";
    statusEl.className = "status ok";
  });
});
