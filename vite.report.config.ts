import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';
import { EMPTY_SLOT } from './src/core/embedded.js';

/**
 * action/report.html: the web app as one file with an empty data slot (see src/core/embedded.ts). It has to work
 * as a pipeline artifact and straight from disk, so scripts, styles and fonts are inside, and its
 * Content-Security-Policy allows no connections at all.
 */
function singleFile(): Plugin {
  return {
    name: 'reviewmap-single-file',
    enforce: 'post',
    generateBundle(_, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset') throw new Error('No index.html in the build.');
      let js = '';
      let css = '';
      for (const [name, file] of Object.entries(bundle)) {
        if (name === 'index.html') continue;
        if (file.type === 'chunk') js += file.code;
        else if (name.endsWith('.css')) css += String(file.source);
        else throw new Error(`${name} would be a separate file.`);
        delete bundle[name];
      }
      js = js.trim().replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3C!--');
      const csp = [
        "default-src 'none'",
        `script-src 'sha256-${createHash('sha256').update(js).digest('base64')}'`,
        "style-src 'unsafe-inline'",
        'img-src data:',
        'font-src data:',
        "base-uri 'none'",
        "form-action 'none'",
      ].join('; ');
      const html = String(page.source)
        .replace(/\r\n/g, '\n') // The same bytes on every system: CI checks that the committed file is current.
        .replace(/\n\s*<script type="module"[^>]*><\/script>/, '')
        .replace(/\n\s*<link rel="(stylesheet|icon|modulepreload)"[^>]*>/g, '')
        .replace(/\n\s*<meta (property="og:|name="twitter:|name="description")[^>]*>/g, '')
        .replace(/<title>.*?<\/title>/, '<title>Review Map</title>')
        .replace('<meta charset="UTF-8" />', () => `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />\n    <meta name="robots" content="noindex" />`)
        .replace('</head>', () => `  <style>${css.trim()}</style>\n  </head>`)
        .replace('</body>', () => `  ${EMPTY_SLOT}\n    <script type="module">${js}</script>\n  </body>`);
      if (/(?:src|href)="\.\//.test(html.replace(/<script type="module">[\s\S]*<\/script>/, ''))) throw new Error('The report still links to another file.');
      this.emitFile({ type: 'asset', fileName: 'report.html', source: html });
      delete bundle['index.html'];
    },
  };
}

/** Latin fonts only, in the one format every browser reads. Other scripts fall back to the system's font. */
function latinFonts(): Plugin {
  return {
    name: 'reviewmap-latin-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!/@fontsource.*\.css/.test(id)) return;
      const faces = code.match(/@font-face\s*\{[^}]*\}/g) ?? [];
      return faces
        .filter((f) => /-latin-(?!ext)[^)]*\.woff2/.test(f))
        .map((f) => f.replace(/,\s*url\([^)]*\.woff\)\s*format\([^)]*\)/g, ''))
        .join('\n');
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [latinFonts(), singleFile()],
  build: { target: 'es2022', outDir: 'action', emptyOutDir: false, assetsInlineLimit: 10_000_000, cssCodeSplit: false, modulePreload: false, rollupOptions: { output: { codeSplitting: false } } },
});
