// End-to-end encryption shared by the upload page, the download page and the tests.
//
// Each file has its own random AES-256-GCM key, which exists only in the share
// link (after "#", never sent to a server) and, encrypted, in the owner's list.
//
//   file blob  = nonce(12) + AES-GCM(fileKey, EPUB bytes)
//   name blob  = nonce(12) + AES-GCM(fileKey, file name)
//   owner blob = nonce(12) + AES-GCM(ownerKey, fileKey)
//
// The upload key is split into an auth token (sent to the server) and ownerKey
// (never sent), so the server cannot read the owner's list either.

export const MAX_BLOB_BYTES = 25 * 1024 * 1024; // Cloudflare KV limit per value
export const OVERHEAD_BYTES = 12 + 16; // nonce + GCM tag
export const MAX_EPUB_BYTES = MAX_BLOB_BYTES - OVERHEAD_BYTES;
const MAX_NAME_BYTES = 500; // KV metadata is limited to 1024 bytes in total

const enc = new TextEncoder();
const dec = new TextDecoder();

export function toB64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromB64(text) {
  const s = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const importAes = (raw) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

// The label and id are authenticated, so blobs cannot be swapped between files.
async function seal(key, label, data) {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(label) }, key, data);
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ct), 12);
  return out;
}

async function open(key, label, blob) {
  const iv = blob.subarray(0, 12);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(label) }, key, blob.subarray(12));
  return new Uint8Array(pt);
}

function shortenName(name) {
  if (enc.encode(name).length <= MAX_NAME_BYTES) return name;
  const chars = [...name.replace(/\.epub$/i, "")];
  while (enc.encode(chars.join("")).length > MAX_NAME_BYTES - 5) chars.pop();
  return chars.join("") + ".epub";
}

export const newUploadKey = () => toB64(randomBytes(32));
export const isUploadKey = (text) => /^[A-Za-z0-9_-]{43}$/.test(text);

export async function deriveOwner(uploadKey) {
  const base = await crypto.subtle.importKey("raw", fromB64(uploadKey), "HKDF", false, ["deriveBits"]);
  const derive = (info) => crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: enc.encode(info) }, base, 256);
  return {
    authToken: toB64(await derive("books-auth-v1")),
    ownerKey: await importAes(await derive("books-owner-v1")),
  };
}

export async function sha256Hex(text) {
  const hash = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function encryptFile(ownerKey, name, bytes) {
  const id = toB64(randomBytes(16));
  const rawKey = randomBytes(32);
  const key = await importAes(rawKey);
  return {
    id,
    keyText: toB64(rawKey),
    blob: await seal(key, "file:" + id, bytes),
    nameBlob: toB64(await seal(key, "name:" + id, enc.encode(shortenName(name)))),
    ownerBlob: toB64(await seal(ownerKey, "owner:" + id, rawKey)),
  };
}

export async function decryptFile(id, keyText, blob) {
  return open(await importAes(fromB64(keyText)), "file:" + id, blob);
}

export async function decryptName(id, keyText, nameBlob) {
  return dec.decode(await open(await importAes(fromB64(keyText)), "name:" + id, fromB64(nameBlob)));
}

export async function decryptOwner(ownerKey, id, ownerBlob) {
  return toB64(await open(ownerKey, "owner:" + id, fromB64(ownerBlob)));
}

export const makeLink = (origin, id, keyText) => `${origin}/#${id}.${keyText}`;

export function parseLink(hash) {
  const m = /^#?([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(hash);
  return m && { id: m[1], keyText: m[2] };
}

// An EPUB is a ZIP file that lists META-INF/container.xml.
export function looksLikeEpub(bytes) {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 3 || bytes[3] !== 4) return false;
  const want = enc.encode("META-INF/container.xml");
  for (let i = bytes.indexOf(want[0]); i !== -1; i = bytes.indexOf(want[0], i + 1)) {
    let j = 1;
    while (j < want.length && bytes[i + j] === want[j]) j++;
    if (j === want.length) return true;
  }
  return false;
}
