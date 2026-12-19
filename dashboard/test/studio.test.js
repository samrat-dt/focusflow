import test from 'node:test';
import assert from 'node:assert/strict';
import { studio, invoke } from '../lib/studio.js';
import { tmpdir, state } from './helpers.js';
import { createApp } from '../lib/server.js';
import { openStore } from '../lib/store.js';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';

function fixture(run) {
  const root = tmpdir('studio-'),
    changes = [],
    children = [];
  const config = { focusRoot: root, focusBin: 'focusflow', terminalApp: 'Terminal.app' };
  const options = {
    config,
    task: () => ({ project: 'demo' }),
    projects: () => [{ slug: 'demo', work_dir: root }],
    dir: () => null,
    history: async () => ({ turns: [{ role: 'user', text: 'Earlier', agent: 'codex' }] }),
    update: async (s, args) => changes.push([s, ...args]),
    create: async (input) => {
      children.push(input);
      return { slug: 'part-' + children.length };
    },
    run,
  };
  return { engine: studio(options), options, changes, children };
}
const request = { slug: 'answer', agent: 'claude', background: true, text: 'Make it' };
test('delegates in project, repairs once, verifies and persists before closing', async () => {
  const prompts = [],
    replies = [
      '{"steps":[{"title":"First","request":"Write","difficulty":"simple"}]}',
      'draft',
      '{"passed":false,"evidence":"missing"}',
      'corrected',
      '{"passed":true,"evidence":"file present"}',
      'final',
      '{"passed":true,"evidence":"tests passed"}',
    ];
  const { engine, options, children, changes } = fixture(async (a, q, o) => {
    prompts.push([q, o]);
    return replies.shift();
  });
  await (
    await engine.start(request)
  ).finished;
  assert.equal(children[0].project, 'demo');
  assert.equal(prompts[1][1].model, 'haiku');
  assert.match(prompts[3][0], /missing/);
  assert.match(prompts[5][0], /corrected/);
  assert.equal(engine.jobs().find((x) => x.slug === 'part-1').parent, 'answer');
  assert.deepEqual(
    changes.filter((x) => x[2] === 'done').map((x) => x[0]),
    ['part-1', 'answer'],
  );
  engine.close();
  const next = studio(options);
  assert.equal(next.turns('answer')[1].text, 'final');
  assert.deepEqual(next.search('FINAL'), ['answer']);
  assert.equal(next.unread().length, 1);
  next.read('answer', next.unread()[0].at);
  assert.equal(next.unread().length, 0);
  await (
    await next.start({ ...request, agent: 'grok', background: false })
  ).finished;
  assert.match(prompts.at(-1)[0], /Earlier/);
  assert.match(prompts.at(-1)[0], /final/);
  next.close();
});
test('malformed or unverified results stay open', async () => {
  const { engine, changes } = fixture(async () => 'bad');
  await (
    await engine.start({ ...request, budget: 'efficient' })
  ).finished;
  assert.equal(engine.jobs()[0].state, 'blocked');
  assert.ok(!changes.some((x) => x[2] === 'done'));
  engine.close();
});
test('stops running work, refuses concurrent starts and rejects invalid agents', async () => {
  const { engine } = fixture(
    async (a, q, { signal }) =>
      new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(Error('aborted')))),
  );
  await assert.rejects(engine.start({ ...request, agent: '--help' }));
  const run = await engine.start(request);
  await assert.rejects(engine.start(request));
  engine.stop('answer');
  await run.finished;
  assert.equal(engine.jobs()[0].state, 'blocked');
  engine.close();
});
test('CLI transport passes prompts as data, not switches', async () => {
  const cwd = tmpdir('studio-cli-');
  for (const agent of ['codex', 'claude', 'grok']) {
    fs.writeFileSync(
      path.join(cwd, agent),
      '#!/bin/sh\necho "$@"\nwhile [ "$#" -gt 0 ]; do if [ "$1" = --prompt-file ]; then /bin/cat "$2"; exit; fi; shift; done\n/bin/cat\n',
      { mode: 0o700 },
    );
    const result = await invoke(agent, '--malicious $(exit 1)', { cwd, env: { PATH: cwd } });
    assert.equal(result.split('\n')[1], '--malicious $(exit 1)');
    assert.doesNotMatch(result.split('\n')[0], /malicious|bypass|dangerously/);
  }
});
test('real HTTP handler serves workspace and protects changes', async () => {
  const config = {
    focusRoot: tmpdir('studio-app-'),
    dataDir: tmpdir('studio-app-'),
    token: 'b'.repeat(64),
    device: 'test',
    tunables: {},
    focusBin: 'focusflow',
  };
  const calls = [];
  const app = createApp({
    config,
    store: openStore(),
    readTasks: () => ({ tasks: [state({ slug: 'demo' })], live: new Set() }),
    focusRun: async (args) => {
      calls.push(args);
      return { stdout: '' };
    },
  });
  app.refresh();
  const get = (url, body, token = config.token) =>
    new Promise((resolve) => {
      const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
      Object.assign(req, {
        url,
        method: body ? 'POST' : 'GET',
        socket: { localPort: 4177 },
        headers: {
          host: 'localhost:4177',
          'content-type': 'application/json',
          'x-focusflow-token': token,
        },
      });
      let code;
      app.server.emit('request', req, {
        writeHead(c) {
          code = c;
        },
        end(data) {
          resolve([code, data]);
        },
      });
    });
  assert.match((await get('/'))[1], /data-studio/);
  assert.match((await get('/studio/'))[1], /live.js/);
  for (const file of ['icons.js', 'studio.css', 'live.js', 'studio.js', 'favicon.svg'])
    assert.equal((await get('/studio/' + file))[0], 200);
  assert.equal((await get('/api/studio', null, 'wrong'))[0], 401);
  assert.equal((await get('/api/studio', { op: 'done', slug: 'demo' }))[0], 200);
  assert.deepEqual(calls.at(-1), ['update', 'task', 'demo', '--status', 'done']);
});
