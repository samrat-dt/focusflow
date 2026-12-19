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
    readiness:{requireReady:async()=>{}},
    readWorkDir: () => config.focusRoot,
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
  assert.match((await get('/'))[1], /settings.js/);
  assert.match((await get('/studio/'))[1], /live.js/);
  for (const file of ['icons.js', 'studio.css', 'live.js', 'studio.js', 'favicon.svg'])
    assert.equal((await get('/ui/' + file))[0], 200);
  assert.equal((await get('/api/studio', null, 'wrong'))[0], 401);
  assert.equal((await get('/api/studio', { op: 'done', slug: 'demo' }))[0], 200);
  assert.deepEqual(calls.at(-1), ['update', 'task', 'demo', '--status', 'done']);
  assert.equal((await get('/api/studio', { op: 'terminal', slug: 'demo' }))[0], 200);
  assert.deepEqual(calls.at(-1), ['do', 'demo', '--terminal']);
  assert.equal(
    (await get('/api/studio', { op: 'preview', slug: 'demo', file: '../private.html' }))[0],
    400,
  );
});

test('team trials rotate workers for the same role and separate verification', async () => {
  const calls = [];
  const { engine, options } = fixture(async (a, p, o) => {
    calls.push({ a, p, o });
    if (p.startsWith('Plan only'))
      return JSON.stringify({
        steps: [1, 2, 3].map((i) => ({ title: 'Task ' + i, request: 'step ' + i, role: 'design' })),
      });
    if (o.readOnly) return '{"passed":true,"evidence":"checks passed"}';
    return 'result';
  });
  engine.close();
  const folder = options.config.focusRoot;
  for (const a of ['codex', 'grok', 'claude'])
    fs.writeFileSync(path.join(folder, a), '', { mode: 0o700 });
  options.config.focusBin = path.join(folder, 'focusflow');
  const team = studio(options);
  await (
    await team.start({ ...request, budget: 'thorough', team: true, model: 'lead-only' })
  ).finished;
  assert.equal(team.jobs().filter((x) => x.state === 'done').length, 4);
  assert.equal(
    new Set(
      team
        .jobs()
        .filter((x) => x.parent)
        .map((x) => x.agent),
    ).size,
    3,
  );
  for (const s of team.jobs()) {
    const turns = team.turns(s.slug);
    assert.notEqual(
      turns.find((x) => x.role === 'assistant').agent,
      turns.find((x) => x.role === 'check').agent,
    );
    assert.ok(team.assignments(s.slug).length);
  }
  assert.ok(calls.every((x) => x.a === 'claude' || !x.o.model));
  team.close();
});
test('a permissions refusal stays blocked and does not trigger an automatic repair', async () => {
  let calls = 0;
  const { engine } = fixture(async () => {
    calls++;
    return 'Automatic approval failed for both the browser launch and local server.';
  });
  await (
    await engine.start({ ...request, budget: 'efficient' })
  ).finished;
  assert.equal(engine.jobs()[0].state, 'blocked');
  assert.equal(calls, 1);
  engine.close();
});
test('Codex JSON transport captures native ID without leaking tool events', async () => {
  const cwd = tmpdir('studio-json-');
  const id = '11111111-1234-1234-1234-123456789012';
  const events = [
    { type: 'thread.started', thread_id: id },
    { type: 'item.completed', item: { type: 'command_execution', text: 'hidden' } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'answer' } },
  ];
  fs.writeFileSync(
    path.join(cwd, 'codex'),
    "#!/bin/sh\n/bin/cat >/dev/null\n/bin/cat <<'EOF'\n" +
      events.map((x) => JSON.stringify(x)).join('\n') +
      '\nEOF\n',
    { mode: 0o700 },
  );
  let saved;
  assert.equal(
    await invoke('codex', 'hello', {
      cwd,
      env: { PATH: cwd },
      onSession: (s) => {
        saved = s;
      },
    }),
    'answer',
  );
  assert.equal(saved, id);
});
test('preview only bundles local HTML and scripts, refuses symlinks and consumes URLs once', async () => {
  const { previewFiles, bundlePreview, previewCache } = await import('../lib/studio-preview.js');
  const cwd = tmpdir('studio-web-');
  const file = 'games/test/index.html';
  assert.deepEqual(previewFiles([{ role: 'assistant', text: '[Play](./' + file + ') ../evil.html' }]), [
    file,
  ]);
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), '<script src="game.js"></script>');
  const js = path.join(cwd, 'games/test/game.js');
  fs.writeFileSync(js, 'console.log(1)');
  const cache = previewCache(),
    url = cache.put(bundlePreview(cwd, file));
  assert.match(cache.take(url), /data:text\/javascript;base64/);
  assert.equal(cache.take(url), null);
  fs.unlinkSync(js);
  fs.symlinkSync(path.join(cwd, file), js);
  assert.throws(() => bundlePreview(cwd, file), /Linked/);
  assert.throws(() => bundlePreview(cwd, '../outside.html'));
});
test('terminal takeover waits for the worker to exit and retains the exact session', async () => {
  let ready;
  const started = new Promise((r) => (ready = r));
  const id = 'abcd1234-1234-1234-1234-123456789012';
  const { engine } = fixture(async (a, p, { signal, onSession }) => {
    onSession(id);
    ready();
    return new Promise((resolve, reject) =>
      signal.addEventListener('abort', () => reject(Error('stopped'))),
    );
  });
  await engine.start({ ...request, background: false });
  await started;
  await engine.handoff(request.slug);
  assert.equal(engine.session(request.slug).sid, id);
  assert.equal(engine.jobs()[0].state, 'blocked');
  engine.close();
});
