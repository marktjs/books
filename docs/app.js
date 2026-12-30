import { parseLink, decryptName, decryptFile } from "./crypto.js";
import { t, formatSize, formatTimeLeft } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const TEXT = {
  noLink: t("Open the full link you were sent to download a file.", "请打开您收到的完整链接来下载文件。"),
  badLink: t("This link is incomplete. Copy the whole link and try again.", "链接不完整，请复制完整链接后重试。"),
  gone: t("This link has expired or does not exist.", "链接已过期或不存在。"),
  badKey: t("This link is damaged, so the file cannot be decrypted.", "链接有误，无法解密文件。"),
  network: t("Could not connect. Check your network and try again.", "连接失败，请检查网络后重试。"),
};

let current = null;
let timer;

function showMessage(text) {
  $("file").hidden = true;
  $("message").hidden = false;
  $("message").textContent = text;
}

function showDetails() {
  if (current.expires <= Date.now()) {
    clearInterval(timer);
    if (!$("download").disabled) showMessage(TEXT.gone);
    return;
  }
  $("details").textContent = `${formatSize(current.size)} · ${formatTimeLeft(current.expires)}`;
}

async function load() {
  clearInterval(timer);
  current = null;
  if (location.hash.length < 2) return showMessage(TEXT.noLink);
  const link = parseLink(location.hash);
  if (!link) return showMessage(TEXT.badLink);

  let info;
  try {
    const res = await fetch(`/api/files/${link.id}/info`);
    if (res.status === 404) return showMessage(TEXT.gone);
    if (!res.ok) throw new Error();
    info = await res.json();
  } catch {
    return showMessage(TEXT.network);
  }
  try {
    current = { ...link, ...info, name: await decryptName(link.id, link.keyText, info.name) };
  } catch {
    return showMessage(TEXT.badKey);
  }
  $("name").textContent = current.name;
  $("message").hidden = true;
  $("file").hidden = false;
  $("status").textContent = "";
  $("wechat").hidden = !/MicroMessenger/i.test(navigator.userAgent);
  showDetails();
  timer = setInterval(showDetails, 30000);
}

async function fetchBlob({ id, size }) {
  const res = await fetch(`/api/files/${id}`);
  if (res.status === 404) throw new Error("gone");
  if (!res.ok) throw new Error("network");
  const out = new Uint8Array(size);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (got + value.length > size) throw new Error("network");
    out.set(value, got);
    got += value.length;
    $("progress").value = got / size;
  }
  if (got !== size) throw new Error("network");
  return out;
}

$("download").addEventListener("click", async () => {
  const file = current;
  $("download").disabled = true;
  $("progress").hidden = false;
  $("progress").value = 0;
  $("status").className = "";
  $("status").textContent = t("Downloading…", "正在下载……");
  try {
    const blob = await fetchBlob(file);
    let bytes;
    try {
      bytes = await decryptFile(file.id, file.keyText, blob);
    } catch {
      throw new Error("badKey");
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/epub+zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    $("status").textContent = t("Done. Check your downloads.", "完成，请查看下载内容。");
  } catch (e) {
    $("status").className = "error";
    $("status").textContent = TEXT[e.message] || TEXT.network;
  } finally {
    $("download").disabled = false;
    $("progress").hidden = true;
  }
});

addEventListener("hashchange", load);
load();
