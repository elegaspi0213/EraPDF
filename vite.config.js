import { defineConfig } from 'vite';

// A strict Content-Security-Policy is injected into production builds only
// (the Vite dev server needs looser rules for hot reload). It blocks the page
// from contacting any other server, so documents cannot be sent anywhere.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

export default defineConfig({
  base: './', // relative paths so the same build runs on Vercel and inside Electron
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  plugins: [
    {
      name: 'inject-csp',
      apply: 'build',
      transformIndexHtml(html) {
        return html.replace(
          '<head>',
          `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`
        );
      },
    },
  ],
});
