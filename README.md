# editpdffree (Folio PDF)

Read and edit PDFs in the browser (deployable to Vercel) or offline as a Windows app.
**Nothing is ever uploaded.** Both versions do all the work on your own computer.

## What it does

| Reading | Editing | Pages |
|---|---|---|
| Continuous scroll, zoom (Ctrl+wheel), fit-width, page jump, thumbnails | Add text (3 fonts, any size/colour), highlight, freehand draw, rectangles, white-out, images, drawn signatures | Rotate, delete, drag to reorder, insert blank page, append another PDF (merge) |

Select tool: click to select, drag to move, arrow keys to nudge (Shift = 10 px), drag the corner handle to resize images and boxes, double-click text to edit it, Delete to remove. Undo/redo with Ctrl+Z / Ctrl+Y.

Shortcuts: `V` select · `T` text · `H` highlight · `D` draw · `R` rectangle · `W` white-out · `I` image · `S` signature · `Ctrl+O` open · `Ctrl+S` save · `Ctrl+Shift+S` save as · `Esc` cancel.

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

Show the **"Windows app"** download button on the site: in Vercel, open Project → Settings → Environment Variables and add
`VITE_WINDOWS_DOWNLOAD_URL = https://github.com/elegaspi0213/editpdffree/releases/latest`, then redeploy.

The production build has a strict Content-Security-Policy (`connect-src 'self'`), so the page itself cannot send a document to any server.

## Windows app

The desktop app is the same code inside Electron, with extra protections:
- every network request is blocked, so it works fully offline
- it uses native Open/Save dialogs, and **Save writes back to the original file**
- it asks before closing if you have unsaved changes
- it registers as an "Open with" handler for `.pdf` files

### Build the installer
- **On a Windows PC:** run `npm install`, then `npm run dist:win`. This creates `release/FolioPDF-Setup-1.0.0.exe` (installer) and `release/FolioPDF-1.0.0-portable.exe`.
- **Without Windows:** push to GitHub and run the **Build Windows app** workflow from the Actions tab. You can also push a tag such as `v1.0.0`; the `.exe` files are then attached to a GitHub Release.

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
