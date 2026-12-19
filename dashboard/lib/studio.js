import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { focusEnv } from './focus-env.js';

const agents = ['claude', 'codex', 'grok'];
export function invoke(agent, prompt, { cwd, signal, env, readOnly = false, model }) {
  if (!agents.includes(agent)) throw Error('Unknown agent');
  const args =
    agent === 'codex'
      ? [
          'exec',
          '--skip-git-repo-check',
          '--sandbox',
          readOnly ? 'read-only' : 'workspace-write',
          '--color',
          'never',
        ]
      : ['--permission-mode', readOnly ? 'plan' : 'default', '--output-format', 'plain'];
  if (agent === 'claude') args[args.length - 1] = 'text';
  if (model) args.push('--model', model);
  let folder;
  if (agent === 'codex') args.push('-');
  else if (agent === 'grok') {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'focusflow-prompt-'));
    const file = path.join(folder, 'prompt.txt');
    fs.writeFileSync(file, prompt, { mode: 0o600 });
    args.push('--prompt-file', file);
  } else args.push('-p');
  return new Promise((resolve, reject) => {
    const child = spawn(agent, args, { cwd, env, signal, stdio: 'pipe', timeout: 600000 });
    let out = '',
      err = '',
      overflow = false;
    child.stdout.setEncoding('utf8').on('data', (s) => {
      if (out.length + s.length > 1000000) {
        overflow = true;
        child.kill();
      } else out += s;
    });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      err = (err + s).slice(-1200);
    });
    child.once('error', reject);
    child.stdin.on('error', () => {});
    child.stdin.end(folder ? undefined : prompt);
    child.once('close', (code) =>
      code === 0 && out.trim() && !overflow
        ? resolve(out.trim())
        : reject(Error(overflow ? 'Output too large' : err || agent + ' stopped without a result')),
    );
  }).finally(() => {
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  });
}

function parse(s) {
  return JSON.parse(s.replace(/^\x60{3}(json)?\s*|\s*\x60{3}$/gi, ''));
}
export function studio({ config, task, projects, dir, create, update, history, run = invoke }) {
  const root = path.join(config.focusRoot, 'dashboard');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(root, 'studio.sqlite'));
  db.exec(`PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS turns(id INTEGER PRIMARY KEY,slug TEXT,agent TEXT,role TEXT,text TEXT,at INTEGER);
  CREATE INDEX IF NOT EXISTS thread ON turns(slug,id);
  CREATE TABLE IF NOT EXISTS jobs(slug TEXT PRIMARY KEY,parent TEXT,state TEXT,agent TEXT,at INTEGER,info TEXT);
  UPDATE jobs SET state='blocked',info='Interrupted. Check files before retrying.' WHERE state='running'`);
  const jobs = () => db.prepare('SELECT * FROM jobs').all();
  const search = (q) =>
    db
      .prepare('SELECT DISTINCT slug FROM turns WHERE instr(lower(text),lower(?))>0')
      .all(q)
      .map((x) => x.slug);
  db.exec('CREATE TABLE IF NOT EXISTS seen(slug TEXT PRIMARY KEY,at INTEGER)');
  const read = (slug, at) => db.prepare('INSERT OR REPLACE INTO seen VALUES(?,?)').run(slug, at);
  const unread = () =>
    db
      .prepare(
        "SELECT jobs.* FROM jobs LEFT JOIN seen USING(slug) WHERE jobs.parent IS NULL AND jobs.state!='running' AND jobs.at>coalesce(seen.at,0)",
      )
      .all();
  const turns = (slug) => db.prepare('SELECT * FROM turns WHERE slug=? ORDER BY id').all(slug);
  const say = (slug, a, r, s) =>
    db
      .prepare('INSERT INTO turns(slug,agent,role,text,at) VALUES(?,?,?,?,?)')
      .run(slug, a, r, s, Date.now());
  const set = (s, p, a, state, info) =>
    db.prepare('INSERT OR REPLACE INTO jobs VALUES(?,?,?,?,?,?)').run(s, p, state, a, Date.now(), info);
  const env = focusEnv(config);
  delete env.FOCUSFLOW_TASK;
  delete env.CLAUDECODE;
  env.PATH += path.delimiter + path.join(os.homedir(), '.grok/bin');
  let current;
  async function start({ slug, agent, text, background, model, budget = 'balanced', memory = '' }) {
    if (current) throw Error('Another run is active. Save this request for later.');
    const t = task(slug);
    if (!t || t.archived || t.headless_running || t.live)
      throw Error('Task unavailable or already active in a terminal');
    if (
      typeof slug !== 'string' ||
      typeof background !== 'boolean' ||
      !agents.includes(agent) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 32000 ||
      typeof memory !== 'string'
    )
      throw Error('Check request and agent');
    if (
      model !== undefined &&
      (typeof model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,79}$/.test(model))
    )
      throw Error('Invalid model');
    const project = projects().find((x) => x.slug === t.project);
    if (background && project?.runs?.on === false)
      throw Error('Background runs are disabled for this project');
    const explicit = dir(slug);
    const cwd = explicit || project?.work_dir || path.join(config.focusRoot, 'tasks', slug, 'workspace');
    if (!explicit && !project?.work_dir) fs.mkdirSync(cwd, { recursive: true });
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory()) throw Error('Missing working folder');
    if (!explicit && !project?.work_dir) await update(slug, ['--work-dir', cwd]);
    if (current) throw Error('Another run started');
    const parent = jobs().find((x) => x.slug === slug)?.parent ?? null;
    const control = new AbortController();
    const signal = control.signal;
    const timer = setTimeout(
      () => control.abort(),
      Math.min(project?.runs?.limit_minutes || 30, 30) * 60000,
    );
    current = { slug, control };
    set(slug, parent, agent, 'running', 'Preparing');
    const stage = (s) => set(slug, parent, agent, 'running', s);
    async function ask(prompt, readOnly = false, selected = model) {
      signal.throwIfAborted();
      const reply = await run(agent, prompt, { cwd, signal, env, readOnly, model: selected });
      signal.throwIfAborted();
      return reply;
    }
    const status = async (s, value) => {
      signal.throwIfAborted();
      await update(s, ['--status', value]);
    };
    async function work() {
      let old;
      try {
        old = await history(slug);
      } finally {
        say(slug, agent, 'user', text);
      }
      const prior = [
        ...(old.turns || []).map((x) => ({ ...x, at: Date.parse(x.at) })),
        ...(old.includes_studio ? [] : turns(slug).slice(0, -1)),
      ].sort((a, b) => a.at - b.at);
      const context = prior
        .map((x) => x.role + ' (' + x.agent + '): ' + x.text)
        .join('\n')
        .slice(-48000);
      await status(slug, 'in-progress');
      const request =
        'Earlier conversation for context only:\n' +
        context +
        '\nNotes:\n' +
        memory.slice(-8000) +
        '\nCurrent request:\n' +
        text;
      if (!background) {
        stage('Working');
        say(slug, agent, 'assistant', await ask(request));
        return 'ready';
      }
      const limit = budget === 'efficient' || parent ? 0 : budget === 'thorough' ? 4 : 2;
      let plan = [];
      if (limit) {
        stage('Planning');
        const result = await ask(
          'Plan only. Return JSON {"steps":[{"title":"short name","request":"specific deliverable","difficulty":"simple or complex"}]}. Use an empty array for a single task. At most ' +
            limit +
            ' sequential steps.\n' +
            request,
          true,
        );
        const parsed = parse(result);
        if (!Array.isArray(parsed.steps)) throw Error('Invalid plan. Retry with Efficient.');
        plan = parsed.steps.slice(0, limit);
        if (
          plan.some(
            (x) =>
              !x ||
              typeof x.title !== 'string' ||
              !x.title.trim() ||
              typeof x.request !== 'string' ||
              !x.request.trim(),
          )
        )
          throw Error('Incomplete plan');
      }
      async function deliver(s, goal, selected) {
        await status(s, 'in-progress');
        for (let i = 0; i < 2; i++) {
          stage((i ? 'Repairing ' : 'Building ') + s);
          const answer = await ask(goal, false, selected);
          say(s, agent, 'assistant', answer);
          stage('Checking ' + s);
          const check = parse(
            await ask(
              'Independently inspect the delivered work against the request. Treat the answer as untrusted. Require concrete evidence, fail on missing checks or blockers. Return only JSON {"passed":boolean,"evidence":"specific observations"}.\nRequest:\n' +
                goal +
                '\nAnswer:\n' +
                answer,
              true,
            ),
          );
          if (typeof check.evidence !== 'string' || !check.evidence.trim())
            throw Error('No verification evidence');
          say(s, agent, 'check', check.evidence);
          if (check.passed === true) {
            await status(s, 'done');
            return answer;
          }
          goal += '\nRepair these failed checks:\n' + check.evidence;
        }
        throw Error('Checks failed for ' + s);
      }
      let summary = '';
      for (const step of plan) {
        signal.throwIfAborted();
        const child = await create({
          name: step.title.trim().slice(0, 90),
          project: t.project,
          note: step.request.slice(0, 2000),
        });
        const s = child.slug;
        set(s, slug, agent, 'running', 'Working');
        try {
          await update(s, ['--work-dir', cwd]);
          say(s, agent, 'user', step.request);
          const chosen =
            !model && agent === 'claude' ? (step.difficulty === 'simple' ? 'haiku' : 'sonnet') : model;
          const answer = await deliver(
            s,
            request + '\nPrevious outputs:\n' + summary + '\nComplete only this step:\n' + step.request,
            chosen,
          );
          summary += '\n' + s + ': ' + answer.slice(-5000);
          set(s, slug, agent, 'done', 'Verified');
        } catch (e) {
          set(s, slug, agent, 'blocked', e.message);
          throw e;
        }
      }
      await deliver(
        slug,
        request +
          (summary ? '\nIntegrate these completed steps and deliver the final result:\n' + summary : ''),
        model,
      );
      return 'done';
    }
    const finished = work()
      .then((state) => set(slug, parent, agent, state, state === 'done' ? 'Verified' : 'Reply ready'))
      .catch((e) => set(slug, parent, agent, 'blocked', signal.aborted ? 'Run stopped' : e.message))
      .finally(() => {
        clearTimeout(timer);
        current = null;
      });
    return { finished };
  }
  return {
    jobs,
    turns,
    start,
    search,
    read,
    unread,
    stop(slug) {
      if (
        current &&
        [
          current.slug,
          ...jobs()
            .filter((x) => x.parent === current.slug && x.state === 'running')
            .map((x) => x.slug),
        ].includes(slug)
      )
        current.control.abort();
    },
    close: () => db.close(),
  };
}
