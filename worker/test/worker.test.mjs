import test, { mock } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import * as c from "../../docs/crypto.js";

const DAY = 24 * 60 * 60 * 1000;
const uploadKey = c.newUploadKey();
const owner = await c.deriveOwner(uploadKey);
const authHash = await c.sha256Hex(owner.authToken);
const NAME = "红楼梦 – 第一卷.epub";

// Never deletes anything, so the tests prove that the Worker enforces expiry itself.
function setup() {
  const store = new Map();
  const FILES = {
    async put(id, body, options) { store.set(id, { body: new Uint8Array(body), ...options }); },
    async delete(id) { store.delete(id); },
    async list() {
      return { list_complete: true, keys: [...store].map(([name, v]) => ({ name, metadata: v.metadata })) };
    },
    async getWithMetadata(id) {
      const v = store.get(id);
      return v ? { value: new Blob([v.body]).stream(), metadata: v.metadata } : { value: null, metadata: null };
    },
  };
  const env = { FILES, UPLOAD_AUTH_HASH: authHash };
  const call = (method, path, { token = owner.authToken, headers = {}, body } = {}) =>
    worker.fetch(new Request("https://books.syson.top" + path, {
      method, body, headers: { ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    }), env);
  const put = async (bytes, options = {}, name = NAME) => {
    const f = await c.encryptFile(owner.ownerKey, name, bytes);
    const res = await call("PUT", `/api/files/${f.id}`, {
      body: f.blob, headers: { "X-Name-Blob": f.nameBlob, "X-Owner-Blob": f.ownerBlob }, ...options,
    });
    return { f, res };
  };
  return { store, call, put };
}

const epub = () => {
  const b = Buffer.alloc(5000, 7);
  Buffer.from([0x50, 0x4b, 3, 4]).copy(b);
  b.write("META-INF/container.xml", 3000);
  return new Uint8Array(b);
};

test("round trip through a share link returns identical bytes and name", async () => {
  const { call, put } = setup();
  const { f, res } = await put(epub());
  assert.equal(res.status, 201);
  const { id, keyText } = c.parseLink(new URL(c.makeLink("https://books.syson.top", f.id, f.keyText)).hash);
  const info = await (await call("GET", `/api/files/${id}/info`, { token: "" })).json();
  assert.equal(await c.decryptName(id, keyText, info.name), NAME);
  const dl = await call("GET", `/api/files/${id}`, { token: "" });
  assert.equal(dl.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await c.decryptFile(id, keyText, new Uint8Array(await dl.arrayBuffer())), epub());
});

test("the server never holds the name, contents or key", async () => {
  const { store, put } = setup();
  const { f } = await put(epub());
  const saved = store.get(f.id);
  const all = Buffer.from(saved.body).toString("latin1") + JSON.stringify(saved.metadata);
  for (const secret of ["META-INF", NAME, f.keyText, uploadKey]) assert.ok(!all.includes(secret));
});

test("wrong key and tampered data are rejected", async () => {
  const f = await c.encryptFile(owner.ownerKey, NAME, epub());
  const other = await c.encryptFile(owner.ownerKey, NAME, epub());
  await assert.rejects(c.decryptFile(f.id, other.keyText, f.blob));
  await assert.rejects(c.decryptFile(other.id, f.keyText, f.blob));
  f.blob[100] ^= 1;
  await assert.rejects(c.decryptFile(f.id, f.keyText, f.blob));
});

test("link, download and list entry all end at exactly 24 hours", async () => {
  mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  try {
    const { store, call, put } = setup();
    const { f } = await put(epub());
    assert.equal(store.get(f.id).expirationTtl, 86400);
    const count = async () => (await (await call("GET", "/api/files")).json()).files.length;
    mock.timers.tick(DAY - 1);
    assert.equal((await call("GET", `/api/files/${f.id}`)).status, 200);
    assert.equal(await count(), 1);
    mock.timers.tick(1);
    assert.equal((await call("GET", `/api/files/${f.id}`)).status, 404);
    assert.equal((await call("GET", `/api/files/${f.id}/info`)).status, 404);
    assert.equal(await count(), 0);
  } finally {
    mock.timers.reset();
  }
});

test("upload, list and remove need the upload key", async () => {
  const { store, call, put } = setup();
  for (const token of ["", "x", c.newUploadKey()]) {
    assert.equal((await put(epub(), { token, body: "x".repeat(50) })).res.status, 401);
    assert.equal((await call("GET", "/api/files", { token })).status, 401);
    assert.equal((await call("DELETE", `/api/files/${"a".repeat(22)}`, { token })).status, 401);
  }
  assert.equal(store.size, 0);
});

test("the owner can recover links from the list and remove files", async () => {
  const { call, put } = setup();
  const { f } = await put(epub());
  const [row] = (await (await call("GET", "/api/files")).json()).files;
  assert.equal(await c.decryptOwner(owner.ownerKey, row.id, row.owner), f.keyText);
  assert.equal((await call("DELETE", `/api/files/${f.id}`)).status, 200);
  assert.equal((await call("GET", `/api/files/${f.id}`)).status, 404);
});

test("size limit: the largest allowed EPUB fits, one byte more is refused", async () => {
  const { put } = setup();
  assert.equal((await put(new Uint8Array(c.MAX_EPUB_BYTES))).res.status, 201);
  assert.equal((await put(new Uint8Array(c.MAX_EPUB_BYTES + 1))).res.status, 413);
});

test("very long names still fit in KV metadata (1024 bytes)", async () => {
  const { store, put } = setup();
  const { f, res } = await put(epub(), {}, "书".repeat(400) + ".epub");
  assert.equal(res.status, 201);
  assert.ok(JSON.stringify(store.get(f.id).metadata).length <= 1024);
  assert.match(await c.decryptName(f.id, f.keyText, f.nameBlob), /^书+\.epub$/);
});

test("only EPUB files are recognised", () => {
  assert.ok(c.looksLikeEpub(epub()));
  assert.ok(!c.looksLikeEpub(new TextEncoder().encode("%PDF-1.7 META-INF/container.xml")));
  assert.ok(!c.looksLikeEpub(Uint8Array.from([0x50, 0x4b, 3, 4, 0, 0])));
});
