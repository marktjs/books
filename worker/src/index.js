// Stores encrypted files for 24 hours. It only ever sees ciphertext: file
// names, contents and decryption keys are never readable here.

const MAX_BLOB_BYTES = 25 * 1024 * 1024; // Cloudflare KV limit per value
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex",
};

const json = (data, status = 200) => Response.json(data, { status, headers: HEADERS });
const fail = (status, error) => json({ error }, status);

async function isOwner(request, env) {
  const token = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("Authorization") || "")?.[1];
  if (!token || !env.UPLOAD_AUTH_HASH) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === env.UPLOAD_AUTH_HASH.trim().toLowerCase();
}

async function upload(request, env, id) {
  const name = request.headers.get("X-Name-Blob") || "";
  const owner = request.headers.get("X-Owner-Blob") || "";
  if (!/^[A-Za-z0-9_-]{38,720}$/.test(name) || !/^[A-Za-z0-9_-]{80}$/.test(owner)) {
    return fail(400, "bad_request");
  }
  if (Number(request.headers.get("Content-Length")) > MAX_BLOB_BYTES) return fail(413, "too_large");
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BLOB_BYTES) return fail(413, "too_large");
  if (body.byteLength <= 28) return fail(400, "bad_request");

  const ttl = Number(env.TTL_SECONDS) || DEFAULT_TTL_SECONDS;
  const expires = Date.now() + ttl * 1000;
  await env.FILES.put(id, body, {
    expirationTtl: ttl,
    metadata: { name, owner, size: body.byteLength, expires },
  });
  return json({ id, expires }, 201);
}

async function list(env) {
  const files = [];
  let cursor;
  do {
    const page = await env.FILES.list({ cursor });
    for (const { name: id, metadata } of page.keys) {
      if (metadata && metadata.expires > Date.now()) files.push({ id, ...metadata });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return json({ files: files.sort((a, b) => b.expires - a.expires) });
}

async function read(env, id, infoOnly) {
  const { value, metadata } = await env.FILES.getWithMetadata(id, { type: "stream" });
  // KV may delete slightly late, so the exact expiry time is enforced here.
  const live = value && metadata && metadata.expires > Date.now();
  if (!live || infoOnly) await value?.cancel();
  if (!live) return fail(404, "not_found");
  if (infoOnly) return json({ name: metadata.name, size: metadata.size, expires: metadata.expires });
  return new Response(value, {
    headers: {
      ...HEADERS,
      "Content-Type": "application/octet-stream",
      "X-Blob-Size": String(metadata.size),
    },
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const { method } = request;

    if (pathname === "/api/files") {
      if (method !== "GET") return fail(405, "method_not_allowed");
      return (await isOwner(request, env)) ? list(env) : fail(401, "unauthorized");
    }

    const match = /^\/api\/files\/([A-Za-z0-9_-]{22})(\/info)?$/.exec(pathname);
    if (!match) return fail(404, "not_found");
    const [, id, info] = match;

    if (method === "GET") return read(env, id, Boolean(info));
    if (info || (method !== "PUT" && method !== "DELETE")) return fail(405, "method_not_allowed");
    if (!(await isOwner(request, env))) return fail(401, "unauthorized");
    if (method === "PUT") return upload(request, env, id);
    await env.FILES.delete(id);
    return json({ ok: true });
  },
};
