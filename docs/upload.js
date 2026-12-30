import {
  MAX_EPUB_BYTES, OVERHEAD_BYTES, isUploadKey, deriveOwner, encryptFile, decryptName, decryptOwner,
  looksLikeEpub, makeLink,
} from "./crypto.js";
import { t, formatSize, formatTimeLeft } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const STORE = "books-upload-key";
const TEXT = {
  wrongKey: t("That upload key is not correct.", "上传密钥不正确。"),
  network: t("Could not connect. Check your network and try again.", "连接失败，请检查网络后重试。"),
  notEpub: t("This is not an EPUB file.", "这不是 EPUB 文件。"),
  tooLarge: t("This file is too large. It must be under 25 MiB (about 26.2 MB).", "文件过大，须小于 25 MiB（约 26.2 MB）。"),
  oneFile: t("Upload one file at a time.", "请一次上传一个文件。"),
};

let owner = null;
let files = [];
let busy = false;

const auth = () => ({ Authorization: `Bearer ${owner.authToken}` });

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, { ...options, headers: auth() });
  } catch {
    throw new Error("network");
  }
  if (res.status === 401) throw new Error("wrongKey");
  if (!res.ok) throw new Error("network");
  return res.json();
}

// ---- Sign in ----

function showLogin(error = "") {
  owner = null;
  $("app").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = error;
}

async function signIn(key) {
  if (!isUploadKey(key)) return showLogin(TEXT.wrongKey);
  owner = await deriveOwner(key);
  try {
    await refresh();
  } catch (e) {
    if (e.message === "wrongKey") localStorage.removeItem(STORE);
    return showLogin(TEXT[e.message] || TEXT.network);
  }
  localStorage.setItem(STORE, key);
  $("key").value = "";
  $("login").hidden = true;
  $("app").hidden = false;
}

$("login").addEventListener("submit", (e) => {
  e.preventDefault();
  signIn($("key").value.trim());
});

$("forget").addEventListener("click", () => {
  localStorage.removeItem(STORE);
  $("result").hidden = true;
  $("link").value = "";
  files = [];
  render();
  showLogin();
});

// ---- Active files ----

async function refresh() {
  const { files: rows } = await api("/api/files");
  files = await Promise.all(rows.map(async (row) => {
    try {
      const keyText = await decryptOwner(owner.ownerKey, row.id, row.owner);
      return { ...row, keyText, title: await decryptName(row.id, keyText, row.name) };
    } catch {
      return { ...row, title: t("Unreadable (uploaded with another key)", "无法读取（使用其他密钥上传）") };
    }
  }));
  render();
}

function render() {
  files = files.filter((f) => f.expires > Date.now());
  $("list-message").textContent = files.length ? "" : t("No active files.", "暂无有效文件。");
  $("list").replaceChildren(...files.map((f) => {
    const name = Object.assign(document.createElement("div"), { className: "name", textContent: f.title });
    const meta = Object.assign(document.createElement("div"), {
      className: "muted",
      textContent: `${formatSize(f.size - OVERHEAD_BYTES)} · ${formatTimeLeft(f.expires)}`,
    });
    const info = Object.assign(document.createElement("div"), { className: "info" });
    info.append(name, meta);

    const actions = Object.assign(document.createElement("div"), { className: "actions" });
    if (f.keyText) {
      const copy = Object.assign(document.createElement("button"), { textContent: t("Copy link", "复制链接") });
      copy.addEventListener("click", () => copyLink(copy, makeLink(location.origin, f.id, f.keyText)));
      actions.append(copy);
    }
    const remove = Object.assign(document.createElement("button"), { textContent: t("Remove", "删除") });
    remove.addEventListener("click", () => removeFile(remove, f));
    actions.append(remove);

    const row = Object.assign(document.createElement("div"), { className: "row" });
    row.append(info, actions);
    const li = document.createElement("li");
    li.append(row);
    return li;
  }));
}

async function removeFile(button, f) {
  if (!confirm(t(`Remove “${f.title}”? Its link will stop working.`, `删除“${f.title}”？其链接将失效。`))) return;
  button.disabled = true;
  try {
    await api(`/api/files/${f.id}`, { method: "DELETE" });
    files = files.filter((x) => x.id !== f.id);
    if ($("link").value.includes(f.id)) $("result").hidden = true;
    render();
  } catch (e) {
    button.disabled = false;
    alert(TEXT[e.message] || TEXT.network);
  }
}

async function copyLink(button, link) {
  const label = t("Copy link", "复制链接");
  try {
    await navigator.clipboard.writeText(link);
    button.textContent = t("Copied", "已复制");
    setTimeout(() => { button.textContent = label; }, 2000);
  } catch {
    prompt(label, link);
  }
}

// ---- Upload ----

function setStatus(text, isError = false) {
  $("result-status").textContent = text;
  $("result-status").className = isError ? "error" : "";
}

// XMLHttpRequest is used because fetch cannot report upload progress.
function send(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/files/${file.id}`);
    xhr.setRequestHeader("Authorization", auth().Authorization);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Name-Blob", file.nameBlob);
    xhr.setRequestHeader("X-Owner-Blob", file.ownerBlob);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) $("progress").value = e.loaded / e.total; };
    xhr.onload = () => {
      if (xhr.status === 201) resolve(JSON.parse(xhr.responseText));
      else reject(new Error({ 401: "wrongKey", 413: "tooLarge" }[xhr.status] || "network"));
    };
    xhr.onerror = () => reject(new Error("network"));
    xhr.send(file.blob);
  });
}

async function uploadFile(file) {
  if (busy) return;
  busy = true;
  $("pick").disabled = true;
  $("result").hidden = false;
  $("result-link").hidden = true;
  $("result-name").textContent = file.name;
  try {
    if (!/\.epub$/i.test(file.name)) throw new Error("notEpub");
    if (file.size > MAX_EPUB_BYTES) throw new Error("tooLarge");
    setStatus(t("Encrypting…", "正在加密……"));
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!looksLikeEpub(bytes)) throw new Error("notEpub");
    const sealed = await encryptFile(owner.ownerKey, file.name, bytes);

    setStatus(t("Uploading…", "正在上传……"));
    $("progress").value = 0;
    $("progress").hidden = false;
    const { expires } = await send(sealed);

    setStatus(t("Ready. This link works for 24 hours.", "已就绪，链接 24 小时内有效。"));
    $("link").value = makeLink(location.origin, sealed.id, sealed.keyText);
    $("result-link").hidden = false;
    // Added here because the server's list can take a minute to include it.
    files.unshift({ id: sealed.id, keyText: sealed.keyText, title: file.name, size: sealed.blob.length, expires });
    render();
  } catch (e) {
    setStatus(TEXT[e.message] || TEXT.network, true);
  } finally {
    $("progress").hidden = true;
    $("pick").disabled = false;
    busy = false;
  }
}

$("pick").addEventListener("click", () => $("input").click());
$("input").addEventListener("change", () => {
  const [file] = $("input").files;
  $("input").value = "";
  if (file) uploadFile(file);
});
$("link").addEventListener("focus", () => $("link").select());
$("copy").addEventListener("click", () => copyLink($("copy"), $("link").value));

// A file dropped anywhere on the page is accepted, so a near miss does not
// make the browser open the file instead.
addEventListener("dragover", (e) => { e.preventDefault(); $("drop").classList.add("over"); });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").classList.remove("over"); });
addEventListener("drop", (e) => {
  e.preventDefault();
  $("drop").classList.remove("over");
  if (!owner || busy) return;
  const dropped = e.dataTransfer.files;
  if (dropped.length === 1) return uploadFile(dropped[0]);
  if (dropped.length > 1) {
    $("result").hidden = false;
    $("result-link").hidden = true;
    $("result-name").textContent = "";
    setStatus(TEXT.oneFile, true);
  }
});

setInterval(() => { if (owner) render(); }, 60000);

const saved = localStorage.getItem(STORE);
if (saved) signIn(saved);
else showLogin();
