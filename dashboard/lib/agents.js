import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { focusEnv, resolveFocusBin } from './focus-env.js';
import os from 'node:os';
import path from 'node:path';

const exec = promisify(execFile);
const providers = {
  claude: {
    status: ['auth', 'status', '--json'],
    login: 'auth login',
    docs: 'https://code.claude.com/docs/en/setup',
  },
  codex: {
    status: ['login', 'status'],
    login: 'login',
    docs: 'https://developers.openai.com/codex/cli/',
  },
  grok: { status: ['usage', '--json'], login: 'login', docs: 'https://grok.com/code' },
};
export function classify(agent, result) {
  const { stdout = '', stderr = '', code } = result;
  const text = stdout + '\n' + stderr;
  if (/expired|invalid.token|invalid_grant/i.test(text)) return 'expired';
  if (
    /not (logged|signed) in|unauthorized|sign in required|please log in|authentication required/i.test(
      text,
    )
  )
    return 'signed out';
  if (/rate.limit|limit reached|usage exhausted|quota exceeded/i.test(text)) return 'limit reached';
  if (/offline|network is unreachable|unable to connect|dns error|could not resolve/i.test(text))
    return 'offline';
  if (/unknown (command|subcommand|option)|unrecognized subcommand/i.test(text))
    return 'update required';
  if (agent === 'claude') {
    try {
      const r = JSON.parse(stdout);
      if (r.loggedIn === false) return 'signed out';
      if (r.loggedIn === true && !code) return 'ready';
    } catch {}
  }
  if (!code && agent === 'codex' && /logged in (using|with)/i.test(text)) return 'ready';
  if (!code && agent === 'grok') {
    try {
      const r = JSON.parse(stdout);
      if (r.authenticated === true) return 'ready';
      if (r.authenticated === false) return 'signed out';
    } catch {}
  }
  return 'unknown';
}
export function agentService(config, execute = exec) {
  const env = focusEnv({ focusBin: 'focusflow', ...config });
  env.PATH += path.delimiter + path.join(os.homedir(), '.grok/bin');
  delete env.CLAUDECODE;
  const opts = { env, cwd: os.homedir(), timeout: 5000, maxBuffer: 65536 };
  const cache = new Map();
  const valid = (a) => Object.hasOwn(providers, a);
  async function check(agent, fresh = false) {
    if (!valid(agent)) throw Error('Unknown agent');
    const cached = cache.get(agent);
    if (!fresh && cached?.until > Date.now()) return cached.value;
    const file = resolveFocusBin(agent, env);
    const value = { agent, file, state: 'not installed', version: '' };
    if (file) {
      try {
        const version = await execute(file, ['--version'], opts);
        value.version = version.stdout.match(/\d+\.\d+(?:\.\d+)?/)?.[0] || '';
        const result = await execute(file, providers[agent].status, opts).catch((e) => e);
        value.state = classify(agent, result);
        if (value.state === 'ready' && agent === 'claude') {
          try {
            const r = JSON.parse(result.stdout);
            value.account = typeof r.email === 'string' ? r.email : undefined;
          } catch {}
        }
        if (agent === 'codex') {
          try {
            value.models = JSON.parse(
              fs.readFileSync(
                path.join(env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'models_cache.json'),
                'utf8',
              ),
            )
              .models.filter((m) => m.visibility !== 'hide')
              .map((m) => m.slug)
              .filter(Boolean);
          } catch {}
        }
      } catch (e) {
        value.state = e.killed ? 'unknown' : 'configuration error';
      }
    }
    cache.set(agent, { value, until: Date.now() + 15000 });
    return value;
  }
  async function requireReady(agent) {
    const r = await check(agent, true);
    if (!['ready', 'unknown'].includes(r.state))
      throw Error(agent + ' · ' + r.state + '. Open Settings → Agents to reconnect.');
    return r;
  }
  async function connect(agent, action) {
    if (!valid(agent)) throw Error('Unknown agent');
    cache.delete(agent);
    if (action === 'setup') return execute('/usr/bin/open', [providers[agent].docs], opts);
    if (action !== 'login') throw Error('Invalid action');
    const file = resolveFocusBin(agent, env);
    if (!file) throw Error('Install this agent first.');
    const terminal = config.terminalApp === 'iTerm2' ? 'iTerm2' : 'Terminal';
    const script = `on run argv
set cmd to quoted form of (item 1 of argv) & " ${providers[agent].login}"
tell application "${terminal}"
activate
${terminal === 'Terminal' ? 'do script cmd' : 'set w to (create window with default profile)\ntell current session of w to write text cmd'}
end tell
end run`;
    await execute('/usr/bin/osascript', ['-e', script, file], { ...opts, timeout: 30000 });
  }
  return {
    check,
    requireReady,
    connect,
    all: (fresh) => Promise.all(Object.keys(providers).map((a) => check(a, fresh))),
  };
}
