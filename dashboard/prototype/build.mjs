// Run with node build.mjs <output.html>. No server, dependencies or external assets.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const read = (name, encoding = 'utf8') => readFileSync(new URL(name, import.meta.url), encoding);
const styles = read('studio.css').replace(
  '../public/ui/fonts/inter.woff2',
  'data:font/woff2;base64,' + read('../public/ui/fonts/inter.woff2', 'base64'),
);
const code = `(() => {
  'use strict';
  try {
    ${read('icons.js')}
    ${read('studio.js')}
  } catch (error) {
    console.error(error);
    const startup = document.getElementById('startup');
    if (startup) startup.textContent = 'Could not start Focusflow. ' + error.message;
    else document.getElementById('shell').textContent = 'Could not start Focusflow. ' + error.message;
  }
})();`;
const hash = (s) => "'sha256-" + createHash('sha256').update(s).digest('base64') + "'";
const file = read('index.html')
  .replace(
    'href="favicon.svg"',
    'href="data:image/svg+xml;base64,' + read('favicon.svg', 'base64') + '"',
  )
  .replace(
    /content="default-src[^"]+"/,
    "content=\"default-src 'none'; style-src " +
      hash(styles) +
      '; script-src ' +
      hash(code) +
      "; img-src data:; font-src data:; form-action 'none'\"",
  )
  .replace(/<link rel="stylesheet"[^>]+>/, () => '<style>' + styles + '</style>')
  .replace(/<script defer[^>]*><\/script>/g, '')
  .replace('</body>', () => '<script>' + code + '</script></body>')
  .replace(
    '</html>',
    () => '<!-- ' + read('../public/ui/fonts/inter-license.txt').replace(/--/g, '- -') + ' -->\n</html>',
  );
writeFileSync(process.argv[2], file);
