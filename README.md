# EraPDF

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)


Read and edit PDFs in the browser (deployable to Vercel) or offline as a Windows app.
**Nothing is ever uploaded.** Both versions do all the work on your own computer.

## What it does

| Reading | Editing | Pages |
|---|---|---|
| Continuous scroll, zoom (Ctrl+wheel), fit-width, page jump, thumbnails | Add text (3 fonts, any size/colour), highlight, freehand draw, rectangles, white-out, images, drawn signatures | Rotate, delete, drag to reorder, insert blank page, append another PDF (merge) |

Select tool: click to select, drag to move, arrow keys to nudge (Shift = 10 px), drag the corner handle to resize images and boxes, double-click text to edit it, Delete to remove. Undo/redo with Ctrl+Z / Ctrl+Y.

Shortcuts: `V` select · `T` text · `H` highlight · `D` draw · `R` rectangle · `W` white-out · `I` image · `S` signature · `Ctrl+O` open · `Ctrl+S` save · `Ctrl+Shift+S` save as · `Esc` cancel. Close the current PDF with the **×** next to its name (`Ctrl+W` in the Windows app).

**White-out vs redaction.** White-out only covers content. When you save a file that has white-out, EraPDF asks if you want to **permanently redact**. If you say yes, the affected pages are saved as images, so the covered text is truly gone (it can't be selected or copied out).

**Limitations:** it does not edit text that is already in the PDF (cover it with white-out and type over it instead). Added text uses the standard PDF fonts, which support Latin characters only; other characters are saved as “?”. Password-protected PDFs can be viewed but not saved.

## Web version: deploy to Vercel

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # outputs dist/
```

Deploy: push this folder to GitHub, then import it at vercel.com/new. Vercel reads `vercel.json` (build `npm run build`, output `dist`), so you don't need to change any settings.
Or use the CLI: `npx vercel --prod`.

The site's download buttons point to this repo's latest release (see Releases below). You can also share `https://<your-site>/download`, which starts the installer download right away.

The production build has a strict Content-Security-Policy (`connect-src 'self'`), so the page itself cannot send a document to any server.

### Search engines (SEO)
The site ships with a search-optimized title and description, a canonical URL, link-preview cards (`og-image.jpg`), structured data (WebApplication, WebSite and FAQPage), a web app manifest, and a `robots.txt` and `sitemap.xml` generated at build time. The heavy PDF engines load only after the page appears, so the first load stays small and fast.

- The site address defaults to `https://editpdffree.vercel.app`. If yours is different (for example a custom domain), set `VITE_SITE_URL` in Vercel → Settings → Environment Variables and redeploy.
- Register the site in [Google Search Console](https://search.google.com/search-console) and [Bing Webmaster Tools](https://www.bing.com/webmasters), then submit `/sitemap.xml`.

## Windows app

The desktop app is the same code inside Electron, with extra protections:
- every network request is blocked, so it works fully offline
- it uses native Open/Save dialogs, and **Save writes back to the original file**
- it asks before closing if you have unsaved changes
- it registers as an "Open with" handler for `.pdf` files

### Releases (automatic)
Every push to `main` makes GitHub Actions build `EraPDF-Setup.exe` (installer) and `EraPDF-Portable.exe` and publish them as release `v<version>`, using the version in `package.json`. To publish a new release, bump `"version"`. Changes to `.md` files alone don't trigger a build.

The website's download buttons link straight to the newest installer:
`https://github.com/elegaspi0213/EraPDF/releases/latest/download/EraPDF-Setup.exe`. This works because the repo is public.

To build on your own Windows PC instead, run `npm install`, then `npm run dist:win`. The `.exe` files are written to `release/`.

Test it locally without packaging: `npm run electron:dev`.

The builds aren't code-signed, so Windows SmartScreen may show "Windows protected your PC" the first time. Click **More info → Run anyway**.

## Project layout
```
index.html, src/        app UI + logic (pdf.js renders pages, pdf-lib writes the PDF)
electron/               desktop shell (main process + preload bridge)
scripts/                copies pdf.js fonts/cmaps into public/ so nothing loads from a CDN
vercel.json             Vercel build + security headers
.github/workflows/      Windows build on GitHub Actions
```

## Support EraPDF ☕

EraPDF is free. If it helps you, you can [buy me a coffee](https://buymeacoffee.com/erabox) or send a tip through **GCash**. Scan the QR code below with the GCash app or any InstaPay app.

<img src="public/img/gcash-qr.png" alt="GCash InstaPay QR code" width="220" />

You'll find the same options on the website and in the Windows app: click **☕ Buy me a coffee** in the top bar.

## Open source: copy it, but keep it open 🔓

This project is **free and open source** under the **[GNU AGPL-3.0](LICENSE)**. You're welcome to copy, use, change and even sell it. In return, your version has to stay open source too.

**If you want to build on it:**
1. **Fork this repo** (the "Fork" button at the top of GitHub) instead of copying the files into a closed project. A fork keeps the link back to the original.
2. **Keep the license.** Leave the `LICENSE` file and the `SPDX-License-Identifier` lines in place. Your changes are also covered by AGPL-3.0.
3. **Publish your source code.** If you share your version, including just **running it as a website** that other people use, you must make your full source code available to those users, for example with a public repo and a link in the app.
4. **Give credit.** Mention that your project is based on EraPDF, with a link back here.
5. **Say what you changed**, and don't present your version as the official one.

What you **can't** do: take this code (or a modified version) and ship it as closed-source software or a closed-source hosted service.

Bug reports, ideas and pull requests are welcome. Contributions to this repo are accepted under the same AGPL-3.0 license.

*This is a plain-language summary. The [LICENSE](LICENSE) file is what legally applies.*

## Third-party software

EraPDF is built on these open-source projects, each under its own license:

| Project | Used for | License |
|---|---|---|
| [PDF.js](https://github.com/mozilla/pdf.js) (Mozilla) | Displaying PDFs | Apache-2.0 |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | Writing edited PDFs | MIT |
| [Electron](https://github.com/electron/electron) | Windows desktop app | MIT |
| [Vite](https://github.com/vitejs/vite) | Build tool | MIT |

All of these licenses are compatible with AGPL-3.0.
