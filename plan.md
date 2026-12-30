I want to build a file sharing hub for single EPUB files on GitHub. People with a non-public access URL can retrieve the file.
Use Cloudflare as a reverse proxy so the URL is books.syson.top, which can be accessed from China.
I want an easy drag and drop interface with an upload button to upload an EPUB file.
Files are stored for only 24 hours. After that, the file and its link are deleted.
Each EPUB must be under 25 MiB (about 26.2 MB).
Transfers are end-to-end encrypted.

---

# Plan: 24-hour private-link EPUB sharing

Status: code built and tested locally on 2026-12-30 (section 8, step 2). Not online yet; steps 1 and 3 to 7 remain.

## 1. How it works

> **Size limit:** each EPUB must be under **25 MiB (about 26.2 MB)**.

1. You drop an EPUB on the upload page. Your browser encrypts it, uploads the encrypted copy, and gives you a secret link:
   `https://books.syson.top/#<random id>.<key>`
2. The person opens the link and clicks **Download**. Their browser downloads the encrypted copy and decrypts it.
3. 24 hours after the upload, the link stops working and the file is deleted automatically.

| Part | Where | Purpose |
| --- | --- | --- |
| Web pages and all code | GitHub (`marktjs/books`), served by GitHub Pages | Upload page and download page |
| Address | Cloudflare proxy | `books.syson.top` in front of GitHub Pages |
| Upload, download, expiry | Cloudflare Worker at `books.syson.top/api/*` | Checks the upload key and the 24-hour limit |
| Encrypted EPUB files | Cloudflare Workers KV, private storage | Deletes each file at its expiry time |

**Why the EPUBs are not stored on GitHub:** Git keeps deleted files in its history, so a file in the public repository would still be retrievable after 24 hours. Workers KV has a built-in expiry for each file. The public repository contains only code, so nobody can see shared files there.

## 2. The 24-hour rule

- The 24 hours start when the upload finishes. The limit is fixed and cannot be extended; upload the file again to get a new link.
- Each file is saved with an automatic expiry of 86,400 seconds (`expirationTtl`), so no scheduled clean-up job is needed.
- The Worker also saves the expiry time and checks it on every request, so the link stops on time even if the storage deletes the file slightly later.
- Downloads are sent with `Cache-Control: no-store`, so Cloudflare and browsers do not keep a cached copy.
- The encrypted file name is stored with the file and expires with it.

What it cannot do: take back a copy someone has already downloaded.

## 3. Encryption and access

**End-to-end encryption**

- Each file gets its own random AES-256-GCM key, made in your browser.
- The key is the part of the link after `#`, which browsers do not send to the server. GitHub and Cloudflare never receive it.
- The file and its name are encrypted before upload and decrypted only in the recipient's browser. HTTPS protects the connection as well.
- Cloudflare can still see the file's size, the times of upload and download, and visitors' IP addresses.
- The link contains the key, so whoever sees the link can open the file. Send links through a channel you trust.
- The encryption code comes from the website itself. Someone who took over the GitHub or Cloudflare account could change it, so use two-factor authentication on both.

**Who can do what**

- **Download:** anyone with the full link, including someone it was forwarded to. There is no public list of files.
- **Upload, list and remove:** only you, with a random upload key. The browser derives two values from it: one proves to the server that you are the owner, and one, never sent, decrypts your file list. The server stores only a hash of the first.

## 4. Upload page

Address: `https://books.syson.top/upload.html`

```
+------------------------------------------+
|                                          |
|          Drag an EPUB file here          |
|                   or                     |
|             [ Upload EPUB ]              |
|    Must be under 25 MiB (about 26.2 MB)  |
|                                          |
+------------------------------------------+
  My Book.epub    Encrypting > Uploading > Ready
  https://books.syson.top/#...      [ Copy link ]

  Active files
  My Book.epub    18 h 20 min left    [ Copy link ] [ Remove ]
```

- Drop one EPUB on the box, or click **Upload EPUB** and choose it. The link appears as soon as the upload finishes.
- The page asks for the upload key once and remembers it in that browser. **Forget key** removes it.
- **Active files** comes from the server, so it is the same on every computer. A new file can take about a minute to appear on another one. Expired files disappear from it.
- **Remove** deletes a file before the 24 hours are up. It can take about a minute to take effect everywhere.
- The page refuses files that are not EPUBs or are over the size limit, and says why.

## 5. Download page

- Shows the file name, size, time left and one **Download** button.
- An expired, removed or wrong link shows the same message: "This link has expired or does not exist."
- Chinese and English text. No external fonts or scripts.
- Works on phones. Apps with built-in browsers, such as WeChat, may require "open in browser".

## 6. Files in the repository

```
docs/index.html        download page
docs/upload.html       upload page
docs/app.js, upload.js
docs/crypto.js         encryption, shared by both pages
docs/i18n.js           Chinese and English text
docs/style.css
docs/CNAME             books.syson.top
docs/.nojekyll
docs/robots.txt
worker/src/index.js    the Worker
worker/wrangler.toml   Worker settings (no secrets)
worker/make-key.mjs    creates the upload key
worker/test/           tests
.gitignore             *.epub, .dev.vars
README.md
```

Worker addresses:

| Request | Upload key | Action |
| --- | --- | --- |
| `PUT /api/files/<id>` | yes | Save an encrypted file for 24 hours |
| `GET /api/files` | yes | List active files |
| `DELETE /api/files/<id>` | yes | Remove a file now |
| `GET /api/files/<id>/info` | no | Encrypted name, size, time left |
| `GET /api/files/<id>` | no | Download |

The Worker checks the size itself. Only the upload page can check that a file is an EPUB, because the Worker sees encrypted data.

## 7. Limits (Cloudflare free plan)

| Limit | Value |
| --- | --- |
| One EPUB | under 25 MiB (about 26.2 MB) |
| All active files together | 1 GB |
| Uploads | 1,000 a day |
| Requests | 100,000 a day |

If you need larger EPUBs, use Cloudflare R2 storage instead. It requires a payment card, and its automatic deletion works in whole days and can run late, so the Worker's own expiry check would enforce the 24 hours.

## 8. Build steps

1. Move this folder out of the lab website repository, or add `books_sharing_website/` to that repository's `.gitignore`. Then run `git init` here.
2. Write the Worker and the two pages. Test locally with Cloudflare's `wrangler dev`, using a short expiry:
   - The downloaded file is identical to the original, including one with a Chinese file name.
   - After expiry, the link, the download and the list entry are all gone.
   - Upload, list and remove fail without the upload key.
   - Stored data contains no readable name, content or key, and a wrong key fails.
   - Files that are too large or not EPUBs are refused.
3. Create the public repository `marktjs/books` and push. In **Settings → Pages**, deploy from branch `main`, folder `/docs`.
4. Set up the domain and proxy (section 9).
5. Create the KV storage, create the upload key with `make-key.mjs`, save its hash with `wrangler secret put UPLOAD_AUTH_HASH`, and deploy the Worker on the route `books.syson.top/api/*`.
6. Upload a sample by drag and drop and again with the button. Test **Remove** on one, and check that the other is gone after 24 hours.
7. Test from China (section 10).

## 9. Cloudflare reverse proxy

Do these in order:

1. In **Settings → Pages**, set the custom domain to `books.syson.top`.
2. In Cloudflare DNS, add `CNAME books -> marktjs.github.io`, **DNS only** (grey cloud).
3. Wait for GitHub to issue the certificate, then turn on **Enforce HTTPS**.
4. Switch the record to **Proxied** (orange cloud). The Worker needs this.
5. Set SSL/TLS mode to **Full (strict)** for this hostname with a Configuration Rule, so other `syson.top` sites are not affected.
6. Turn off features that inject scripts into this hostname (Rocket Loader, Email Address Obfuscation, Web Analytics). The pages handle keys and should run only their own code.

If GitHub later fails to renew the certificate, switch the record to DNS only until it renews, then proxy it again. Uploads and downloads stop during that time.

## 10. Access from China

Recipients connect only to Cloudflare, never to GitHub. This helps if GitHub is the part that is blocked or slow, but it does not guarantee access: Cloudflare's free plan has no servers in mainland China, and speed varies by network and time of day. Guaranteed fast access would need mainland hosting and an ICP filing.

Test a small and a large EPUB from China Telecom, China Unicom and China Mobile if possible, at different times of day, and from a link opened in WeChat. A slow or failed download matters more now, because the recipient has only 24 hours to retry.

If it is too slow or unreachable, move the site to a paid Hong Kong server under the same domain.
