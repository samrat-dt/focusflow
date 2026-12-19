import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from './helpers.js';
import { agentService, classify } from '../lib/agents.js';
import { studio } from '../lib/studio.js';

test('authentication probes distinguish positive evidence, errors and unavailable information', () => {
  for (const [a, out, expected] of [
    ['claude', '{"loggedIn":true}', 'ready'],
    ['claude', '{"loggedIn":false}', 'signed out'],
    ['codex', 'Logged in using ChatGPT', 'ready'],
    ['codex', 'Not logged in', 'signed out'],
    ['grok', 'Run /usage instead', 'unknown'],
    ['grok', '{"authenticated":true}', 'ready'],
    ['claude', 'invalid_grant', 'expired'],
    ['codex', 'usage exhausted', 'limit reached'],
    ['grok', 'network is unreachable', 'offline'],
    ['claude', 'unknown command', 'update required'],
  ])
    assert.equal(classify(a, { stdout: out }), expected);
});
test('connection uses fixed login commands, refreshes status and never returns raw credentials', async () => {
  const root = tmpdir('ff-connect-'),
    calls = [];
  const bin = path.join(root, 'claude');
  fs.writeFileSync(bin, '', { mode: 0o700 });
  let connected = false;
  const service = agentService(
    { focusBin: path.join(root, 'focusflow'), terminalApp: 'iTerm2' },
    async (f, args) => {
      calls.push([f, args]);
      if (f === '/usr/bin/osascript') connected = true;
      return {
        stdout:
          args[0] === '--version' ? '2.1.1' : JSON.stringify({ loggedIn: connected, secret: 'nope' }),
      };
    },
  );
  await assert.rejects(service.requireReady('claude'), /signed out/);
  await service.connect('claude', 'login');
  const status = await service.requireReady('claude');
  assert.equal(status.state, 'ready');
  assert.ok(!JSON.stringify(status).includes('nope'));
  assert.ok(
    calls.some(
      ([f, args]) => f === '/usr/bin/osascript' && args[1].includes('auth login') && args.at(-1) === bin,
    ),
  );
  await assert.rejects(service.connect('constructor', 'login'));
  await assert.rejects(service.connect('claude', 'sh'));
});
test('missing readiness prevents a task mutation or provider invocation', async () => {
  const root = tmpdir('ff-prereq-');
  const service = studio({
    config: { focusBin: 'focusflow', focusRoot: root },
    task: () => ({}),
    readiness: {
      requireReady: async () => {
        throw Error('signed out');
      },
    },
    projects: () => [],
    update: () => assert.fail(),
    run: () => assert.fail(),
  });
  await assert.rejects(
    service.start({ slug: 'test', agent: 'claude', background: true, text: 'draft' }),
    /signed out/,
  );
  assert.equal(service.jobs().length, 0);
  assert.equal(service.turns('test').length, 0);
  service.close();
});
