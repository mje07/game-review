// Cache-busting: GitHub Pages lets browsers cache files for 10 minutes, so after a
// deploy a browser can mix a new index.html with old modules and crash. This tags
// every local script, stylesheet and data URL with ?v=<content hash>.
// Run before every commit: node tools/stamp.mjs
import fs from 'node:fs';
import crypto from 'node:crypto';

const files = ['index.html', 'css/app.css', ...fs.readdirSync('js').map((f) => `js/${f}`)];
const strip = (s) => s.replace(/\?v=[0-9a-f]+/g, '');
const hash = crypto.createHash('sha1');
for (const f of [...files, 'data/openings.json']) hash.update(strip(fs.readFileSync(f, 'utf8')));
const v = hash.digest('hex').slice(0, 10);

const tag = (url) => `${url}?v=${v}`;
for (const f of files) {
  let s = strip(fs.readFileSync(f, 'utf8'));
  if (f.endsWith('.js')) {
    s = s.replace(/(from\s+'|import\(')(\.{1,2}\/[^'?]+\.js)'/g, (_, pre, url) => `${pre}${tag(url)}'`);
    s = s.replace(/fetch\('(data\/openings\.json)'\)/g, (_, url) => `fetch('${tag(url)}')`);
  } else if (f.endsWith('.html')) {
    s = s.replace(/(href|src)="((?:css|js|vendor)\/[^"?]+\.(?:css|js))"/g, (_, attr, url) => `${attr}="${tag(url)}"`);
  }
  fs.writeFileSync(f, s);
}
console.log('stamped', v);
