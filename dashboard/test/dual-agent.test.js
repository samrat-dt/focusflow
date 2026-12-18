import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { openStore } from '../lib/store.js';
import { createApp } from '../lib/server.js';
import { state, tmpdir } from './helpers.js';

test('task history and agent selection use authenticated, validated commands', async () => {
  const calls = [];
  const config = { token: 'a'.repeat(64), device: 'test', dataDir: tmpdir('ff-data-'), focusRoot: tmpdir('ff-root-'), terminalApp: 'iTerm2', focusBin: 'focusflow', tunables: { stale_days: 5, due_soon_days: 3 } };
  const app = createApp({
    config, store: openStore(),
    readTasks: () => ({ tasks: [state({ slug: 'sample', status: 'in-progress', has_session: true, harness: 'codex' })], live: new Set() }),
    readProjects: () => [],
    focusRun: async args => {
      calls.push(args);
      return { stdout: args[0] === 'transcript' ? '{"turns":[{"text":"hello"}]}' : 'opened' };
    },
  });
  app.refresh();
  function request(url, body, token = config.token) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, { method: body ? 'POST' : 'GET', url, socket: { localPort: 4177 },
      headers: { host: 'localhost:4177', 'content-type': 'application/json', 'x-focusflow-token': token } });
    return new Promise(resolve => {
      let status;
      app.server.emit('request', req, { writeHead(code) { status = code; }, end(data) { resolve({ status, data: JSON.parse(data) }); } });
    });
  }
  assert.equal((await request('/api/history?slug=sample', null, 'bad')).status, 401);
  assert.equal((await request('/api/history?slug=sample')).data.turns[0].text, 'hello');
  assert.deepEqual(calls.at(-1), ['transcript', 'sample', '--json']);
  assert.equal((await request('/api/open', { slug: 'sample', harness: '--force' })).status, 400);
  assert.equal((await request('/api/tasks/sample/message', { mode: 'codex', text: 'continue' })).status, 200);
  assert.deepEqual(calls.at(-1), ['do', 'sample', '--queue', '--with', 'continue']);
  for (const harness of ['claude', 'codex', 'grok']) {
    assert.equal((await request('/api/open', { slug: 'sample', harness })).status, 200);
    assert.deepEqual(calls.at(-1), ['do', 'sample', '--harness', harness]);
  }
});
