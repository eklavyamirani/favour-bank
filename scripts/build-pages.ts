// The static demo for GitHub Pages, in dist/: the frontend from public/,
// plus src/demo/browser.ts (compiled to dist/js/ by tsconfig.pages.json),
// loaded before app.js so it answers the app's API calls in the browser.
// Every path is relative, so it works under the project sub-path.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';

const dist = new URL('../dist/', import.meta.url);
cpSync(new URL('../public/', import.meta.url), dist, { recursive: true });

const page = new URL('index.html', dist);
const html = readFileSync(page, 'utf8');
const app = '<script type="module" src="app.js"></script>';
if (!html.includes(app)) throw new Error(`public/index.html no longer has ${app}`);
// Module scripts run in document order, so the demo's fetch is in place first.
writeFileSync(page, html.replace(app, `<script type="module" src="js/demo/browser.js"></script>\n  ${app}`));
console.log('dist/: the Pages demo');
