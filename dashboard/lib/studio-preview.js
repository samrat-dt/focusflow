import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Only preview HTML explicitly mentioned in a task's agent replies.
export function previewFiles(turns) {
  const names = new Set();
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue;
    for (const [, file] of turn.text.matchAll(/(?:^|[\s(`'"])(?:\.\/)?((?:[\w-]+\/)*[\w-]+\.html?)\b/gi))
      names.add(file);
  }
  return [...names].slice(-6);
}
export function bundlePreview(root, file) {
  const base = fs.realpathSync(root);
  let remaining = 6 * 1024 * 1024;
  function read(relative) {
    if (!/^(?:[\w-]+\/)*[\w.-]+\.(?:html?|js|css)$/i.test(relative)) throw Error('Unsupported asset');
    const full = path.resolve(base, relative);
    if (fs.realpathSync(full) !== full) throw Error('Linked files cannot be previewed');
    const st = fs.statSync(full);
    if (!st.isFile() || (remaining -= st.size) < 0) throw Error('Preview too large');
    return fs.readFileSync(full);
  }
  return read(file)
    .toString('utf8')
    .replace(
      /(<(?:script\b[^>]*?\bsrc|link\b[^>]*?\bhref)\s*=\s*["'])(?:\.\/)?([\w./-]+\.(js|css))(["'])/gi,
      (_, before, asset, ext, after) => {
        if (asset.includes('..') || asset.startsWith('/'))
          throw Error('Asset outside the preview folder');
        return (
          before +
          'data:text/' +
          (ext === 'js' ? 'javascript' : 'css') +
          ';base64,' +
          read(path.join(path.dirname(file), asset)).toString('base64') +
          after
        );
      },
    );
}
export function previewCache() {
  const pages = new Map();
  return {
    put(html) {
      const url = '/preview/' + crypto.randomUUID();
      if (pages.size >= 4) pages.delete(pages.keys().next().value);
      pages.set(url, { html, expires: Date.now() + 30000 });
      return url;
    },
    take(url) {
      const page = pages.get(url);
      pages.delete(url);
      return page?.expires > Date.now() ? page.html : null;
    },
  };
}
