// SPDX-License-Identifier: AGPL-3.0-or-later
// Thin layer that hides the difference between the web build and the
// Windows desktop build (Electron exposes window.eraDesktop via preload).

export const desktop = typeof window !== 'undefined' ? window.eraDesktop ?? null : null;
export const isDesktop = !!desktop;

const pdfPickerTypes = [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }];

function pickWithInput(input) {
  return new Promise((resolve) => {
    input.value = '';
    const done = () => {
      window.removeEventListener('focus', onFocus);
      const file = input.files?.[0];
      resolve(file ?? null);
    };
    // 'cancel' is supported in modern Chromium; focus is a fallback.
    const onFocus = () => setTimeout(() => { if (!input.files?.length) resolve(null); }, 600);
    input.addEventListener('change', done, { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    window.addEventListener('focus', onFocus, { once: true });
    input.click();
  });
}

/** Ask the user for a PDF. Returns { name, bytes, handle?, path? } or null. */
export async function pickPdf(fallbackInput) {
  if (desktop) return desktop.openPdf();
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await window.showOpenFilePicker({ types: pdfPickerTypes, multiple: false });
      const file = await handle.getFile();
      return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), handle };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      // fall through to the <input> on browsers that refuse the picker
    }
  }
  const file = await pickWithInput(fallbackInput);
  if (!file) return null;
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export async function fileToPdf(file) {
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), path: desktop?.pathForFile?.(file) };
}

export async function pickFile(input) {
  return pickWithInput(input);
}

/**
 * Save bytes. `target` is { name, handle?, path? } from when the file was opened.
 * Returns the (possibly new) target, or null if cancelled.
 */
export async function savePdf(bytes, target, { saveAs = false } = {}) {
  if (desktop) {
    const res = await desktop.savePdf(bytes, { path: saveAs ? null : target?.path, name: target?.name });
    return res ? { ...target, name: res.name, path: res.path } : null;
  }

  let handle = saveAs ? null : target?.handle;
  if (!handle && window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: target?.name || 'document.pdf', types: pdfPickerTypes });
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      handle = null;
    }
  }
  if (handle) {
    try {
      if (handle.requestPermission && (await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
        throw new Error('Permission denied');
      }
      const w = await handle.createWritable();
      await w.write(bytes);
      await w.close();
      return { ...target, name: handle.name, handle };
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      console.warn('File System Access save failed, falling back to download', err);
    }
  }

  // Plain download fallback (Firefox / Safari).
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = target?.name || 'document.pdf';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { ...target };
}

const DEFAULT_TITLE = typeof document !== 'undefined' ? document.title : 'EraPDF';

export function setDirty(dirty, title) {
  document.title = (dirty ? '• ' : '') + (title ? `${title} — EraPDF` : DEFAULT_TITLE);
  desktop?.setDirty?.(dirty);
}
