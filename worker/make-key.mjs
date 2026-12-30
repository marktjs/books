// Creates a new upload key: node make-key.mjs
import { newUploadKey, deriveOwner, sha256Hex } from "../docs/crypto.js";

const key = newUploadKey();
const { authToken } = await deriveOwner(key);

console.log(`Upload key (keep it in your password manager, paste it into the upload page):
  ${key}

UPLOAD_AUTH_HASH (give this to the Worker with "npx wrangler secret put UPLOAD_AUTH_HASH"):
  ${await sha256Hex(authToken)}`);
