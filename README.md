# 24-hour EPUB sharing

Drop an EPUB on the upload page, send the link. After 24 hours the file and link are deleted.

- **Each EPUB must be under 25 MiB (about 26.2 MB).**
- Files are encrypted in the browser. The key is only in the link, after `#`.
- This repository holds only code. Never commit EPUBs, links or the upload key.

Upload page: <https://books.syson.top/upload.html>

## First-time setup

Set up GitHub Pages and the proxied Cloudflare DNS record first (`plan.md`, section 9). Then:

```bash
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create FILES      # put the printed id in wrangler.toml
node make-key.mjs                           # save the upload key in a password manager
npx wrangler secret put UPLOAD_AUTH_HASH    # paste the hash printed above
npx wrangler deploy
```

If the upload key leaks or is lost, run the last three commands again. Links already sent keep working until they expire.

## Local testing

```bash
cd worker
npm test
node make-key.mjs
echo 'UPLOAD_AUTH_HASH=<hash>' > .dev.vars
npm run dev                                 # add: -- --var TTL_SECONDS:60  for a 1-minute expiry
```
