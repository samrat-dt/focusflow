import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
process.chdir(fileURLToPath(new URL('../', import.meta.url)));
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
const { createApp } = await import(process.cwd() + '/lib/server.js');
const { openStore } = await import(process.cwd() + '/lib/store.js');
const { readTasks } = await import(process.cwd() + '/lib/focus-reader.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-e2e-'));
const bin = root + '/focusflow';
execFileSync('go', ['build', '-o', bin, '.'], { cwd: '..' });
process.env.HOME = root;
process.env.FOCUSFLOW_ROOT = root + '/data';
execFileSync(bin, ['init']);
for (const a of ['codex', 'claude', 'grok'])
  fs.writeFileSync(
    root + '/' + a,
    `#!/bin/sh
case "$1" in
--version) echo 1.2.3; exit ;;
auth) echo '{"loggedIn":true}'; exit ;;
login) echo 'Logged in using ChatGPT'; exit ;;
usage) echo '{"authenticated":true}'; exit ;;
esac
if [ "$1" = --permission-mode ]; then
  while [ "$#" -gt 0 ]; do
    if [ "$1" = --prompt-file ]; then input=$(/bin/cat "$2"); break; fi
    shift
  done
fi
if [ -z "$input" ]; then input=$(/bin/cat); fi
case "$input" in
"Plan only"*) echo '{"steps":[{"title":"First step","request":"Make artifact"}]}' ;;
"Independently"*) test -f artifact.txt && echo '{"passed":true,"evidence":"artifact.txt exists"}' ;;
*) echo "Test file" >artifact.txt; echo "Delivered" ;;
esac
`,
    { mode: 0o700 },
  );
const config = {
  focusRoot: process.env.FOCUSFLOW_ROOT,
  focusBin: bin,
  terminalApp: 'Terminal.app',
  device: 'test',
  dataDir: root + '/cache',
  tunables: {},
  token: '1'.repeat(64),
};
const app = createApp({ config, store: openStore(), readTasks: () => readTasks({ focusBin: bin }) });
app.refresh();
function api(url, body) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req, {
    url: '/api/' + url,
    method: body ? 'POST' : 'GET',
    socket: { localPort: 4177 },
    headers: {
      host: 'localhost:4177',
      'content-type': 'application/json',
      'x-focusflow-token': config.token,
    },
  });
  return new Promise((resolve, reject) => {
    let status;
    app.server.emit('request', req, {
      writeHead(code) {
        status = code;
      },
      end(data) {
        if (status !== 200) reject(Error(data));
        else resolve(JSON.parse(data));
      },
    });
  });
}
const { slug: project } = await api('projects/new', { name: 'Trial', work_dir: root });
const { slug } = await api('capture', { name: 'Send test', note: 'Test', project });
for (const agent of ['codex', 'claude', 'grok']) {
  await api('studio', {
    slug,
    op: 'start',
    agent,
    text: 'Run test ' + agent,
    background: agent === 'grok',
  });
  for (let i = 0; i < 100; i++) {
    const j = (await api('studio')).jobs.find((x) => x.slug === slug);
    if (j.state === 'blocked') throw Error(j.info);
    if (j.state !== 'running') break;
    await new Promise((r) => setTimeout(r, 100));
  }
}
const result = await api('history?slug=' + slug);
assert.equal(result.includes_studio, true);
assert.equal(result.turns.length, 7);
assert.deepEqual(
  (await api('tasks')).tasks.filter((x) => x.project === project).map((x) => x.status),
  ['done', 'done'],
);
assert.equal(fs.readFileSync(root + '/artifact.txt', 'utf8').trim(), 'Test file');
const free = await api('capture', { name: 'Independent' });
await api('studio', {
  slug: free.slug,
  op: 'start',
  agent: 'codex',
  text: 'Test unfiled',
  background: false,
});
for (let i = 0; i < 100; i++) {
  const j = (await api('studio')).jobs.find((x) => x.slug === free.slug);
  if (j.state === 'blocked') throw Error(j.info);
  if (j.state === 'ready') break;
  await new Promise((r) => setTimeout(r, 100));
}
assert.equal(
  fs
    .readFileSync(path.join(config.focusRoot, 'tasks', free.slug, 'workspace', 'artifact.txt'), 'utf8')
    .trim(),
  'Test file',
);
await api('studio', { slug: free.slug, op: 'move', project });
await api('studio', { slug: free.slug, op: 'move', project: null });
fs.rmSync(root, { recursive: true, force: true });
console.log(
  'PASS: real Go CLI, project, three provider doubles, child task, verification, closure and merged history',
);
