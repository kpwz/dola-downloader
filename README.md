# Dola Downloader — Free AI Image & Video Downloader Without Watermark

> **🌐 Live tool: [https://dola-downloader.pages.dev](https://dola-downloader.pages.dev)**

Free online **Dola watermark remover** and downloader. Paste a `dola.com` share link to download AI-generated images (up to 2048px) and videos (up to 1080p) **without watermark** — no login, no upload, no browser extension.

Built for the international **Dola** app (the overseas version of Doubao / 豆包), formerly known as **Cici**. Available in **10 languages**: English, 简体中文, 繁體中文, Español, Português (BR), Bahasa Indonesia, Bahasa Melayu, Русский, Tiếng Việt, Filipino.

---

## ✨ Features

- **True watermark-free originals** — pulls the original files from the official share data, not a blurred "inpaint" of the watermark. Full resolution, zero quality loss.
- **Images & videos** — save AI images (Seedream) and AI videos (Seedance) as original MP4 / PNG / JPEG files.
- **No upload, no login** — just paste a share link; everything runs in your browser at the edge.
- **Instant previews** — blurred thumbnail shows immediately, then cross-fades to the clean full-resolution original.
- **Fast & global** — powered by Cloudflare Pages Functions (edge workers), ~1s parsing.
- **Mobile friendly** — works in any mobile browser; no app needed.
- **Works on 10 languages** — with hreflang, localized SEO metadata, and browser-language auto-redirect.

## 🔧 How it works

1. In the **Dola** app, open the AI reply with the image/video → tap **Share → Copy link**.
2. Paste the `https://www.dola.com/thread/...` link into the [live tool](https://dola-downloader.pages.dev) and hit **Fetch**.
3. Click **Download (no watermark)** on any result. Done.

> Not affiliated with ByteDance. Only accepts **dola.com** links (not doubao.com). Please respect Dola's Terms of Service and only download media you have rights to.

## 🛠️ Tech stack

| Layer | Tech |
| --- | --- |
| Frontend | Single-file HTML/CSS/JS, 10 static language pages + hreflang + JSON-LD |
| Backend | Cloudflare Pages Functions (`/api/parse`, `/api/download`) |
| Parsing | Dola share API → extract `image_ori_raw` / decode `main_url` (Base64 + qAAB AES-CBC) |
| Security | Host allowlist (SSRF guard), HTML-safe rendering (no XSS), edge cache |

## 🚀 Self-host

```bash
git clone https://github.com/kpzw/dola-downloader.git
cd dola-downloader
# Cloudflare Pages: framework = None, build command = (empty), build output = public
# functions/ must stay at repository root — Cloudflare auto-detects it as backend functions.
```

Or deploy from CLI:

```bash
npx wrangler pages deploy public --project-name=dola-downloader
```

## 🔍 SEO keywords

dola downloader · dola watermark remover · dola ai image download · dola video without watermark · download dola video · dola.com downloader · seedream image download · seedance video download · cici ai watermark remover

---

**⭐ Star this repo if it helps, and visit the [live tool](https://dola-downloader.pages.dev)!**
