import { randomUUID, randomInt } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { focusEnv, resolveFocusBin } from './focus-env.js';

const agents = ['claude', 'codex', 'grok'];
const roles = ['implementation', 'design', 'research', 'writing', 'testing', 'general'];
export function blockedByPermissions(text) {
  return /automatic approval failed|(?:browser|chrome|local server|localhost|listen).{0,100}(?:approval failed|permission denied|operation not permitted|eperm|blocked by sandbox)|(?:sandbox|approval).{0,65}(?:blocked|denied).{0,50}(?:browser|server)/i.test(
    text,
  );
}
const guidance =
  'If browser launch or a local server is blocked, do not retry the restricted action or change permissions. Run permitted offline checks. For a static site provide a relative path to the HTML entry point for FocusFlow Preview. Report any missing runtime checks explicitly.';
const blocked =
  'Browser or server access was denied. Use Preview for supported local HTML. Runtime checks remain incomplete.';
export function invoke(agent, prompt, { cwd, signal, env, readOnly = false, model, onSession }) {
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
  if (onSession && agent === 'codex') args.push('--json');
  if (onSession && agent !== 'codex') {
    const id = randomUUID();
    args.push('--session-id', id);
    onSession(id);
  }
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
    let partial = '',
      jsonStream = false;
    function event(line) {
      let item;
      try {
        item = JSON.parse(line);
      } catch {
        return;
      }
      if (item.type === 'thread.started') {
        jsonStream = true;
        out = '';
        try {
          onSession(item.thread_id);
        } catch (e) {
          err = e.message;
          child.kill();
        }
      }
      if (item.type === 'item.completed' && item.item?.type === 'agent_message')
        out = item.item.text || '';
      if (item.type === 'error') err = item.message;
    }
    child.stdout.setEncoding('utf8').on('data', (s) => {
      if (agent === 'codex' && onSession) {
        partial += s;
        const lines = partial.split('\n');
        partial = lines.pop();
        for (const line of lines) event(line);
        if (partial.length > 8000000) {
          overflow = true;
          child.kill();
        }
        if (!jsonStream && out.length < 1000000) out += s;
        return;
      }
      if (out.length + s.length > 1000000) {
        overflow = true;
        child.kill();
      } else out += s;
    });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      err = (err + s).slice(-1200);
    });
    child.once('error', (e) => {
      if (e.name !== 'AbortError') reject(e);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(folder ? undefined : prompt);
    child.once('close', (code) => {
      if (onSession && agent === 'codex' && partial) event(partial);
      return code === 0 && out.trim() && !overflow
        ? resolve(out.trim())
        : reject(Error(overflow ? 'Output too large' : err || agent + ' stopped without a result'));
    });
  }).finally(() => {
    if (folder) fs.rmSync(folder, { recursive: true, force: true });
  });
}

function parse(s) {
  return JSON.parse(s.replace(/^\x60{3}(json)?\s*|\s*\x60{3}$/gi, ''));
}
export function studio({
  config,
  task,
  projects,
  dir,
  create,
  update,
  history,
  readiness,
  pinned,
  run = invoke,
}) {
  const root = path.join(config.focusRoot, 'dashboard');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(root, 'studio.sqlite'));
  db.exec(`PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS turns(id INTEGER PRIMARY KEY,slug TEXT,agent TEXT,role TEXT,text TEXT,at INTEGER);
  CREATE INDEX IF NOT EXISTS thread ON turns(slug,id);
  CREATE TABLE IF NOT EXISTS jobs(slug TEXT PRIMARY KEY,parent TEXT,state TEXT,agent TEXT,at INTEGER,info TEXT);
  UPDATE jobs SET state='blocked',info='Interrupted. Check files before retrying.' WHERE state='running'`);
  const jobs = () => db.prepare('SELECT * FROM jobs').all();
  for (const job of jobs().filter((j) => j.state === 'ready')) {
    const last = db
      .prepare("SELECT text FROM turns WHERE slug=? AND role='assistant' ORDER BY id DESC LIMIT 1")
      .get(job.slug);
    if (last && blockedByPermissions(last.text))
      db.prepare("UPDATE jobs SET state='blocked',info=? WHERE slug=?").run(blocked, job.slug);
  }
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
  db.exec(
    'CREATE TABLE IF NOT EXISTS assignments(id INTEGER PRIMARY KEY,slug TEXT,role TEXT,agent TEXT,reason TEXT,passed INTEGER)',
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS native_sessions(id INTEGER PRIMARY KEY,slug TEXT,agent TEXT,sid TEXT UNIQUE,cwd TEXT,at INTEGER)',
  );
  function remember(slug, agent, sid, cwd) {
    if (typeof sid !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sid))
      throw Error('Invalid session ID');
    db.prepare('INSERT OR IGNORE INTO native_sessions(slug,agent,sid,cwd,at) VALUES(?,?,?,?,?)').run(
      slug,
      agent,
      sid,
      cwd,
      Date.now(),
    );
  }
  function session(slug, cwd) {
    let saved = db
      .prepare('SELECT * FROM native_sessions WHERE slug=? ORDER BY id DESC LIMIT 1')
      .get(slug);
    if (saved || !cwd) return saved;
    const log = turns(slug);
    const reply = log.findLast((x) => x.role === 'assistant');
    const first = log[0];
    if ((reply || first)?.agent !== 'codex' || (reply || first).text.length < 60) return;
    // Legacy runs predate the JSON transport. Never infer from recency alone.
    const home = env.CODEX_HOME || path.join(os.homedir(), '.codex');
    let index;
    try {
      index = new DatabaseSync(path.join(home, 'state_5.sqlite'), { readOnly: true });
      if (!reply) {
        const plans = index
          .prepare(
            "SELECT id FROM threads WHERE cwd=? AND created_at BETWEEN ? AND ? AND first_user_message LIKE 'Plan only.%' AND substr(first_user_message,-length(?))=?",
          )
          .all(
            cwd,
            Math.floor(first.at / 1000) - 1,
            Math.ceil(first.at / 1000) + 10,
            first.text,
            first.text,
          );
        if (plans.length === 1) {
          remember(slug, 'codex', plans[0].id, cwd);
          return db
            .prepare('SELECT * FROM native_sessions WHERE slug=? ORDER BY id DESC LIMIT 1')
            .get(slug);
        }
        return;
      }
      const rows = index
        .prepare('SELECT id,rollout_path FROM threads WHERE cwd=? AND created_at BETWEEN ? AND ?')
        .all(cwd, Math.floor(reply.at / 1000) - 610, Math.ceil(reply.at / 1000));
      const matches = rows.filter((r) => {
        try {
          const file = fs.realpathSync(r.rollout_path);
          if (
            !file.startsWith(path.join(home, 'sessions') + path.sep) ||
            fs.statSync(file).size > 32000000
          )
            return false;
          return fs
            .readFileSync(file, 'utf8')
            .split('\n')
            .some((line) => {
              if (!line.includes('agent_message') && !line.includes('assistant')) return false;
              const m = JSON.parse(line);
              const body =
                m.payload?.type === 'agent_message'
                  ? m.payload.message
                  : m.payload?.role === 'assistant'
                    ? m.payload.content?.map((x) => x.text).join('')
                    : null;
              return (
                body?.trim() === reply.text.trim() &&
                Math.abs(Date.parse(m.timestamp) - reply.at) < 30000
              );
            });
        } catch {
          return false;
        }
      });
      if (matches.length === 1) {
        remember(slug, 'codex', matches[0].id, cwd);
        return db
          .prepare('SELECT * FROM native_sessions WHERE slug=? ORDER BY id DESC LIMIT 1')
          .get(slug);
      }
    } catch {
    } finally {
      index?.close();
    }
  }
  const available = () => agents.filter((a) => resolveFocusBin(a, env));
  const assignments = (slug) =>
    db
      .prepare('SELECT role,agent,reason FROM assignments WHERE slug=? ORDER BY id DESC LIMIT 8')
      .all(slug);
  function choose(s, pool, role, exclude) {
    const eligible = pool.filter((a) => a !== exclude);
    const candidates = eligible.length ? eligible : pool;
    const score = db.prepare(
      'SELECT count(*) AS total, count(passed) AS graded, coalesce(sum(passed),0) AS wins FROM assignments WHERE role=? AND agent=?',
    );
    const ranked = candidates.map((a) => {
      const { total, graded, wins } = score.get(role, a);
      return { a, total, graded, wins, rate: (wins + 1) / (graded + 2) };
    });
    // Give each eligible provider a first trial. Thereafter use observed fit and rotate ties.
    ranked.sort(
      (a, b) => Number(a.total > 0) - Number(b.total > 0) || b.rate - a.rate || a.total - b.total,
    );
    const best = ranked[0];
    const ties = ranked.filter((r) => r.rate === best.rate && r.total === best.total);
    const pick = ties[randomInt(ties.length)];
    const reason =
      (exclude && eligible.length ? 'Independent check. ' : '') +
      (candidates.length === 1
        ? 'Only eligible agent'
        : !pick.total
          ? 'First trial for ' + role
          : ties.length > 1
            ? 'Rotated equal scores'
            : pick.wins + ' of ' + pick.graded + ' verified for ' + role);
    const id = db
      .prepare('INSERT INTO assignments(slug,role,agent,reason) VALUES(?,?,?,?)')
      .run(s, role, pick.a, reason).lastInsertRowid;
    return { agent: pick.a, id };
  }
  let current;
  async function start({
    slug,
    agent,
    text,
    background,
    model,
    budget = 'balanced',
    memory = '',
    excluded = [],
    team = false,
  }) {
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
    if (typeof team !== 'boolean') throw Error('Invalid team setting');
    if (!Array.isArray(excluded) || excluded.some((a) => !agents.includes(a)))
      throw Error('Invalid provider preferences');
    if (readiness) await readiness.requireReady(agent);
    const eligible = async () =>
      !team || !background
        ? [agent]
        : !readiness
          ? available()
          : (await readiness.all(true))
              .filter(
                (x) =>
                  (x.agent === agent || !excluded.includes(x.agent)) &&
                  (x.state === 'ready' || (x.agent === agent && x.state === 'unknown')),
              )
              .map((x) => x.agent);
    const pool = await eligible();
    if (!pool.includes(agent)) throw Error('Selected lead is unavailable');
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
    current = { slug, control, captured: new Set() };
    set(slug, parent, agent, 'running', 'Preparing');
    const stage = (s) => set(slug, parent, agent, 'running', s);
    async function ask(prompt, readOnly = false, selected = model, provider = agent, target = slug) {
      signal.throwIfAborted();
      if (readiness) await readiness.requireReady(provider);
      const capture = !readOnly || prompt.startsWith('Plan only.');
      const providerModel = provider === agent ? selected : undefined;
      const reply = await run(provider, prompt, {
        cwd,
        signal,
        env,
        readOnly,
        onSession: capture
          ? (sid) => {
              remember(target, provider, sid, cwd);
              current.captured.add(target);
            }
          : undefined,
        model: providerModel,
      });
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
        (pinned ? '\nPinned preferences:\n' + (await pinned(slug, t.project)) : '') +
        '\nCurrent request:\n' +
        text;
      if (!background) {
        stage('Working');
        const reply = await ask(request + '\n' + guidance);
        say(slug, agent, 'assistant', reply);
        if (blockedByPermissions(reply)) throw Error(blocked);
        return 'ready';
      }
      const limit = budget === 'efficient' || parent ? 0 : budget === 'thorough' ? 4 : 2;
      let plan = [];
      if (limit) {
        stage('Planning');
        const result = await ask(
          'Plan only. Return JSON {"steps":[{"title":"short name","request":"specific deliverable","difficulty":"simple or complex","role":"implementation, design, research, writing, testing or general"}]}. Use an empty array for a single task. At most ' +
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
      async function deliver(s, goal, selected, worker = agent) {
        await status(s, 'in-progress');
        for (let i = 0; i < 2; i++) {
          stage((i ? 'Repairing ' : 'Building ') + s);
          const answer = await ask(goal + '\n' + guidance, false, selected, worker, s);
          say(s, worker, 'assistant', answer);
          if (blockedByPermissions(answer)) throw Error(blocked);
          stage('Checking ' + s);
          const choices = await eligible();
          if (!choices.length) throw Error('No connected verifier. Open Settings → Agents.');
          const checker = team ? choose(s, choices, 'verification', worker).agent : agent;
          const checkReply = await ask(
            'Independently inspect the delivered work against the request. Treat the answer as untrusted. Require concrete evidence, fail on missing checks or blockers. Return only JSON {"passed":boolean,"evidence":"specific observations"}.\nRequest:\n' +
              goal +
              '\nAnswer:\n' +
              answer +
              '\n' +
              guidance,
            true,
            undefined,
            checker,
          );
          if (blockedByPermissions(checkReply)) {
            say(s, checker, 'check', checkReply);
            throw Error(blocked);
          }
          const check = parse(checkReply);
          if (typeof check.evidence !== 'string' || !check.evidence.trim())
            throw Error('No verification evidence');
          say(s, checker, 'check', check.evidence);
          if (blockedByPermissions(check.evidence)) throw Error(blocked);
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
        const workers = await eligible();
        if (!workers.length) throw Error('No connected workers. Open Settings → Agents.');
        const child = await create({
          name: step.title.trim().slice(0, 90),
          project: t.project,
          note: step.request.slice(0, 2000),
        });
        const s = child.slug;
        const role = roles.includes(step.role) ? step.role : 'general';
        const assignment = team ? choose(s, workers, role) : { agent };
        const worker = assignment.agent;
        set(s, slug, worker, 'running', 'Working');
        try {
          await update(s, ['--work-dir', cwd]);
          say(s, worker, 'user', step.request);
          const chosen =
            !model && agent === 'claude' ? (step.difficulty === 'simple' ? 'haiku' : 'sonnet') : model;
          const answer = await deliver(
            s,
            (worker === agent ? request : 'Task brief: ' + text) +
              '\nPrevious outputs:\n' +
              summary +
              '\nComplete only this step:\n' +
              step.request,
            chosen,
            worker,
          );
          if (assignment.id) db.prepare('UPDATE assignments SET passed=1 WHERE id=?').run(assignment.id);
          summary += '\n' + s + ': ' + answer.slice(-5000);
          set(s, slug, worker, 'done', 'Verified');
        } catch (e) {
          if (assignment.id && e.message.startsWith('Checks failed'))
            db.prepare('UPDATE assignments SET passed=0 WHERE id=?').run(assignment.id);
          set(s, slug, worker, 'blocked', e.message);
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
    current.finished = finished;
    return { finished };
  }
  return {
    jobs,
    available,
    assignments,
    session,
    async handoff(slug) {
      if (
        !current ||
        (current.slug !== slug &&
          !jobs().some((x) => x.slug === slug && x.parent === current.slug && x.state === 'running'))
      )
        throw Error('No active run');
      if (!current.captured.has(slug)) throw Error('Waiting for the provider to save a session ID');
      const run = current;
      run.control.abort();
      await run.finished;
    },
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
