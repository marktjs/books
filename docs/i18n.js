// Chinese for Chinese browsers, English for everyone else.
const zh = /^zh/i.test(navigator.language || "");
document.documentElement.lang = zh ? "zh-CN" : "en";

export const t = (en, cn) => (zh ? cn : en);

for (const el of document.querySelectorAll("[data-zh]")) {
  if (zh) el.textContent = el.dataset.zh;
}

export const formatSize = (bytes) => {
  const mb = bytes / 1e6;
  return mb < 0.1 ? `${Math.ceil(bytes / 1000)} KB` : `${mb.toFixed(1)} MB`;
};

export function formatTimeLeft(expires) {
  const min = Math.max(0, Math.ceil((expires - Date.now()) / 60000));
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? t(`${h} h ${m} min left`, `剩余 ${h} 小时 ${m} 分钟`) : t(`${m} min left`, `剩余 ${m} 分钟`);
}
