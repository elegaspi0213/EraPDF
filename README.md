# editpdffree (Folio PDF)

Read and edit PDFs in the browser (deployable to Vercel) or offline as a Windows app.
**Nothing is ever uploaded.** Both versions do all the work on your own computer.

## What it does

| Reading | Editing | Pages |
|---|---|---|
| Continuous scroll, zoom (Ctrl+wheel), fit-width, page jump, thumbnails | Add text (3 fonts, any size/colour), highlight, freehand draw, rectangles, white-out, images, drawn signatures | Rotate, delete, drag to reorder, insert blank page, append another PDF (merge) |

Select tool: click to select, drag to move, arrow keys to nudge (Shift = 10 px), drag the corner handle to resize images and boxes, double-click text to edit it, Delete to remove. Undo/redo with Ctrl+Z / Ctrl+Y.

Shortcuts: `V` select · `T` text · `H` highlight · `D` draw · `R` rectangle · `W` white-out · `I` image · `S` signature · `Ctrl+O` open · `Ctrl+S` save · `Ctrl+Shift+S` save as · `Esc` cancel. Close the current PDF with the **×** next to its name (`Ctrl+W` in the Windows app).

**White-out vs redaction.** White-out only covers content. When you save a file that has white-out, Folio asks if you want to **permanently redact**. If you say yes, the affected pages are saved as images, so the covered text is truly gone (it can't be selected or copied out).

**Limitations:** it does not edit text that is already in the PDF (cover it with white-out and type over it instead). Added text uses the standard PDF fonts, which support Latin characters only; other characters are saved as “?”. Password-protected PDFs can be viewed but not saved.

## Web version: deploy to Vercel

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # outputs dist/
```

Deploy: push this folder to GitHub, then import it at vercel.com/new. Vercel reads `vercel.json` (build `npm run build`, output `dist`), so you don't need to change any settings.
Or use the CLI: `npx vercel --prod`.

The site's download buttons point to the public releases repo (see Releases below). To link somewhere else, set `VITE_WINDOWS_DOWNLOAD_URL` and `VITE_WINDOWS_PORTABLE_URL` in Vercel.

The production build has a strict Content-Security-Policy (`connect-src 'self'`), so the page itself cannot send a document to any server.

## Windows app

The desktop app is the same code inside Electron, with extra protections:
- every network request is blocked, so it works fully offline
- it uses native Open/Save dialogs, and **Save writes back to the original file**
- it asks before closing if you have unsaved changes
- it registers as an "Open with" handler for `.pdf` files

### Releases (automatic)
Every push to `main` makes GitHub Actions build `FolioPDF-Setup.exe` (installer) and `FolioPDF-Portable.exe` and publish them as release `v<version>`, using the version in `package.json`. To publish a new release, bump `"version"`. Changes to `.md` files alone don't trigger a build.

**Public downloads while the source stays private:** the website's download buttons link to
`https://github.com/elegaspi0213/editpdffree-releases/releases/latest/download/FolioPDF-Setup.exe`.
To make that link work:
1. Create a **public** repo named `editpdffree-releases` and tick "Add a README" (it needs one commit).
2. Create a fine-grained personal access token at github.com/settings/personal-access-tokens. Give it access to **only** `editpdffree-releases`, with **Contents: Read and write**.
3. In this repo, open Settings → Secrets and variables → Actions and add a secret named `RELEASES_TOKEN` containing that token.

If `RELEASES_TOKEN` isn't set, releases are published in this private repo instead.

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
