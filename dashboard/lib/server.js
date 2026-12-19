import {previewCache,previewFiles,bundlePreview} from './studio-preview.js';
import { studio } from './studio.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tick } from './snapshotter.js';
import { signalsFor } from './signals.js';
import { makeEvent, appendEvent } from './event-log.js';
import { runFocus } from './focus-run.js';
import { focusEnv } from './focus-env.js';
import { readProjects as readFocusProjects, readProjectsFull as readFocusProjectsFull, readOwners as readFocusOwners, readWorkDir as readFocusWorkDir, readSession as readFocusSession, readRun as readFocusRun, readBus as readFocusBus } from './focus-reader.js';
import { buildActivity } from './activity-map.js';
import { buildNeeds, buildSince } from './needs.js';
import { learnedBias, createGate, inQuietHours } from './attention.js';
import { gitSince, latestSummary } from './proof.js';
import { taskEditArgs, projectEditArgs, writeBrief, writeNote, validateSettings, saveSettings, SETTINGS, EditError } from './editing.js';
import { lastActivity } from './activity.js';
import { tailLog, pidAlive } from './runs.js';
import { spawn } from 'node:child_process';
import { buildOverview, buildArchive } from './hierarchy.js';
import { runPickFolder } from './pick-folder.js';
import { isWorking } from './activity.js';
import { validateName, slugify, uniqueSlug, thinBrief, isStubBrief, CaptureError, MAX_NOTE } from './capture.js';
import { SLUG } from './slug.js';
import { createPoller, buildInbox, buildThread } from './inbox.js';
import { checkText, queueBody, headlessBody, parseFocusId } from './send.js';
import { createNotifier } from './notifier.js';
import {agentService} from './agents.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const STATIC = {
  '/studio/': ['ui/index.html','text/html; charset=utf-8'],
  '/': ['ui/index.html', 'text/html; charset=utf-8'],
};
const PRIORITIES = ['high', 'medium', 'low'];
const MAX_BODY = 64 * 1024;
const FOCUSFLOW_DO_TIMEOUT_MS = 30000;
// A project made from the capture dialog defaults to this repo (the server runs from it).
const DEFAULT_PROJECT_DIR = path.resolve(PUBLIC_DIR, '..');

class HttpError extends Error {
  // `data` adds fields to the JSON error body (e.g. the project a failed capture had already created).
  constructor(status, message, data) { super(message); this.status = status; this.data = data; }
}
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': CSP,
    ...extra,
  });
  res.end(body);
}
const json = (res, status, obj, extra) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8', extra);
const fail = (res, status, message, extra) => json(res, status, { error: message }, extra);

function tokenOk(given, expected) {
  const a = Buffer.from(String(given ?? ''));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The redesigned front end: ES modules, styles, fonts and icons under public/ui/. Only files inside that
// directory are served, by exact extension; anything else is a 404.
const UI_TYPES = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.html': 'text/html; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};
function serveUi(res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname.slice('/ui/'.length)); } catch { return fail(res, 400, 'bad path'); }
  const root = path.join(PUBLIC_DIR, 'ui');
  const file = path.resolve(root, rel);
  const type = UI_TYPES[path.extname(file).toLowerCase()];
  if (!type || rel.includes('\0') || (file !== root && !file.startsWith(root + path.sep))) return fail(res, 404, 'not found');
  let body;
  try { body = fs.readFileSync(file); } catch { return fail(res, 404, 'not found'); }
  return send(res, 200, body, type, { 'cache-control': 'no-cache' });
}

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

// JSON only (a cross-site form or text/plain POST cannot be JSON), size-limited.
function readJson(req, max = MAX_BODY) {
  return new Promise((resolve, reject) => {
    if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
      req.resume();
      return reject(new HttpError(415, 'content-type must be application/json'));
    }
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size <= max) chunks.push(c);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (size > max) return reject(new HttpError(413, 'body too large'));
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(new HttpError(400, 'body is not valid JSON')); }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) return reject(new HttpError(400, 'body must be a JSON object'));
      resolve(body);
    });
  });
}

export function createApp({
  readiness, config, store, readTasks, malformed = 0, now = () => new Date(), notifier: injectedNotifier = null,
  focusRun = (args, { env, timeoutMs }) => runFocus(args, { focusBin: config.focusBin, env, timeoutMs }),
  pickFolder = opts => runPickFolder(opts),
  readProjects = () => readFocusProjects({ focusRoot: config.focusRoot, dbName: config.focusDbName }),
  readProjectsFull = () => readFocusProjectsFull({ focusRoot: config.focusRoot, dbName: config.focusDbName }),
  readOwners = () => readFocusOwners({ focusRoot: config.focusRoot, dbName: config.focusDbName }),
  // Fire-and-forget (used for `done`, whose KB sweep can take minutes; the status flips first).
  focusRunDetached = (args, { env }) => { const c = spawn(config.focusBin, args, { env, detached: true, stdio: 'ignore' }); c.on('error', () => {}); c.unref(); return Promise.resolve(); },
  readWorkDir = ({ slug }) => readFocusWorkDir({ focusRoot: config.focusRoot, dbName: config.focusDbName, slug }),
  readSession = ({ slug }) => readFocusSession({ focusRoot: config.focusRoot, dbName: config.focusDbName, slug }),
  readBus = opts => readFocusBus({ focusRoot: config.focusRoot, dbName: config.focusDbName, ...opts }),
  readRun = ({ slug }) => readFocusRun({ focusRoot: config.focusRoot, dbName: config.focusDbName, slug }),
  activityHome = undefined,
  mirror = null,
  sync = null,
}) {
  // The real notifier is always built enabled; the Settings switch (notifications) is checked per banner.
  const rawNotifier = injectedNotifier ?? createNotifier({ enabled: true });
  // Urgent news always gets through; everything else waits out quiet hours and arrives as one summary.
  const gate = createGate({ notify: a => { if (injectedNotifier || config.tunables.notifications !== false) rawNotifier.notify(a); }, quietHours: () => (config.tunables.quiet_hours === undefined ? '22:00-08:00' : config.tunables.quiet_hours), now });
  // While Focusflow.app is running it shows native, clickable notifications itself (it says so on every
  // poll), so the server's own banners stand down to avoid showing everything twice.
  let appSeenAt = 0;
  const appActive = () => now().getTime() - appSeenAt < 45000;
  const notifier = { notify: a => { if (!appActive()) gate.notify(a); }, status: () => rawNotifier.status() };
  const status = { lastTickAt: null, lastError: null, mirrorError: null, live: new Set(), working: new Set(), malformed, runStates: null };

  // Idle vs working, for the (small) currently-live set only, claude harness only (the transcript
  // layout for other harnesses is unverified — see the design spec). Any read failure (missing
  // focusflow.db, locked, no session row) just leaves that slug out of the set: never wrong, sometimes
  // just coarser.
  function computeWorking(liveSet) {
    const working = new Set();
    for (const slug of liveSet) {
      try {
        const t = store.getTask(slug);
        if (t?.harness !== 'claude') continue;
        const session = readSession({ slug });
        if (!session) continue;
        const workDir = readWorkDir({ slug });
        if (!workDir) continue;
        if (isWorking({ workDir, sessionId: session.sessionId, now: now(), windowMs: config.tunables.working_window_seconds * 1000, home: activityHome })) {
          working.add(slug);
        }
      } catch { /* leave this slug idle */ }
    }
    return working;
  }

  // A headless run that ends is the moment the user has been waiting for: say so. The first look at
  // each task only records its state (nothing is announced for runs that ended before we started).
  function noteRunTransitions() {
    const next = new Map(store.tasks().map(t => [t.slug, t.auto_run_status ?? null]));
    const prev = status.runStates;
    status.runStates = next;
    if (!prev) return;
    const arrivals = [];
    for (const [slug, st] of next) {
      if (prev.get(slug) !== 'running' || st === 'running') continue;
      const t = store.getTask(slug);
      if (!t || t.status === 'paused') continue; // a run the user stopped is not news
      const failed = st === 'dead' || st === 'timed_out';
      arrivals.push({ slug, name: t.name, urgent: failed, body: st === 'timed_out' ? 'Stopped at the project’s time limit.' : failed ? 'The background run stopped unexpectedly.' : t.status === 'review' ? 'Finished. Ready for your review.' : 'Claude finished working on this.' });
    }
    if (arrivals.length) { try { notifier.notify(arrivals); } catch { /* a banner is a nicety */ } }
  }

  // Read focusflow, record what changed, mirror focusflow's text files, and tell sync.
  function refresh() {
    // A pull may be rewriting files under data/: wait for the next tick.
    if (sync?.treeLocked) return { events: [], skipped: true, error: null };
    let pendingLive = null;
    let result;
    try {
      result = tick({
        store, dataDir: config.dataDir, device: config.device, now: now(),
        readTasks: () => { const r = readTasks(); pendingLive = r.live; return r; },
      });
    } catch (err) {
      result = { events: [], skipped: true, error: err.message };
    }
    if (result.skipped) {
      status.lastError = result.error;
    } else {
      status.lastError = null;
      status.live = pendingLive ?? new Set();
      status.working = computeWorking(status.live);
      status.lastTickAt = now();
    }
    if (!result.skipped) noteRunTransitions();
    try { gate.flush(); } catch { /* a banner is a nicety */ }
    let mirrored = 0;
    if (mirror) {
      try {
        const m = mirror();
        mirrored = m.copied.length;
        status.mirrorError = m.errors.length ? m.errors.join('; ') : null;
      } catch (err) {
        status.mirrorError = err.message;
      }
    }
    if (result.events.length || mirrored) sync?.noteChange();
    sync?.maybeRetry();
    return result;
  }

  // "Open in a terminal" and "status" are two independent facts: a live session that is not a
  // headless run is a terminal someone can look at, whatever stage the task is in (paused, review...).
  const view = t => ({
    ...t,
    live: status.live.has(t.slug),
    working: status.working.has(t.slug),
    terminal_open: status.live.has(t.slug) && t.auto_run_status !== 'running',
    headless_running: t.auto_run_status === 'running',
    signals: signalsFor(t, { live: status.live.has(t.slug), working: status.working.has(t.slug), now: now(), tunables: config.tunables }),
  });

  function detail(slug) {
    const task = store.getTask(slug);
    if (!task) return null;
    const dir = path.join(config.focusRoot, 'tasks', slug);
    let files = [];
    try { files = fs.readdirSync(path.join(dir, 'updates')).filter(f => f.endsWith('.md')).sort().reverse(); } catch { /* no notes */ }
    const v = view(task);
    return {
      task: v,
      brief: readText(path.join(dir, 'brief.md')),
      notes: files.map(f => ({
        file: f,
        date: (/^\d{4}-\d{2}-\d{2}/.exec(f) ?? [null])[0],
        text: readText(path.join(dir, 'updates', f)) ?? '',
      })),
      session: {
        harness: task.harness, has_session: task.has_session, started: task.session_started,
        last_resumed: task.session_last_resumed, live: v.live, auto_run_status: task.auto_run_status,
      },
    };
  }

  // A running task's latest sign of life: its newest transcript step, else when the run started.
  function runActivityMap(tasks) {
    const out = new Map();
    for (const t of tasks) {
      if (t.auto_run_status !== 'running') continue;
      try {
        const row = readRun({ slug: t.slug });
        if (!row) continue;
        const act = row.sessionId && row.workDir ? lastActivity({ workDir: row.workDir, sessionId: row.sessionId, home: activityHome }) : null;
        const at = act?.at ?? row.started;
        if (at) out.set(t.slug, at);
      } catch { /* unknown: never flagged as stalled */ }
    }
    return out;
  }

  function needsYou() {
    const tasks = store.tasks().map(view);
    return buildNeeds({
      tasks, messages: store.messages(config.device), now: now(),
      rules: store.attentionRules(), bias: learnedBias(store.attentionActs()),
      runActivity: runActivityMap(tasks), stallMs: (config.tunables.stall_minutes ?? 15) * 60000,
    });
  }

  // The human just dealt with `slug`: remember how long each of its open items had waited, once per
  // item, so the ranking learns what this person handles fast and what they leave.
  // Returns a function to call once the action succeeded (the items are read before they disappear).
  function noteActed(slug, kinds) {
    let items = [];
    try { items = needsYou().items.filter(i => i.slug === slug && kinds.includes(i.kind) && !store.hasActed(i.key, i.fp)); } catch { /* best effort */ }
    return () => {
      for (const i of items) {
        const waited = Math.max(0, (now().getTime() - Date.parse(i.at)) / 1000);
        try { record('attention.acted', `task:${slug}`, { key: i.key, fp: i.fp, kind: i.kind, project: i.project, waited_seconds: Number.isFinite(waited) ? Math.round(waited) : 0 }); } catch { /* best effort */ }
      }
    };
  }

  const NEED_KEY = /^(question|failed|review|stalled|overdue|waiting):[a-z0-9][a-z0-9-]*$/;
  // Snooze presets resolve against local time: "tomorrow" means 8am tomorrow.
  function snoozeUntil(body) {
    const n = now();
    switch (body.preset) {
      case '1h': return new Date(n.getTime() + 3600000).toISOString();
      case '3h': return new Date(n.getTime() + 3 * 3600000).toISOString();
      case 'tomorrow': { const d = new Date(n); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); }
      case 'change': return null;
      case undefined: break;
      default: throw new HttpError(400, 'preset must be 1h, 3h, tomorrow or change');
    }
    if (body.until === null || body.until === undefined) return null;
    if (Number.isNaN(Date.parse(body.until))) throw new HttpError(400, 'until must be an ISO timestamp');
    return new Date(body.until).toISOString();
  }

  function attentionAction(op, body) {
    if (typeof body.key !== 'string' || !NEED_KEY.test(body.key)) throw new HttpError(400, 'bad key');
    const subject = `task:${body.key.split(':')[1]}`;
    if (op === 'restore') { record('attention.restored', subject, { key: body.key }); return { ok: true }; }
    if (typeof body.fp !== 'string' || body.fp.length > 64) throw new HttpError(400, 'bad fp');
    if (op === 'dismiss') { record('attention.dismissed', subject, { key: body.key, fp: body.fp }); return { ok: true }; }
    const until = snoozeUntil(body);
    record('attention.snoozed', subject, { key: body.key, fp: body.fp, until });
    return { ok: true, until };
  }

  // What a headless run is doing right now: state, elapsed time, its latest step and a log tail.
  function runInfo(slug) {
    const row = readRun({ slug });
    if (!row) return null;
    const running = row.status === 'running';
    const startMs = row.started ? Date.parse(row.started) : NaN;
    const endMs = row.finished ? Date.parse(row.finished) : running ? now().getTime() : NaN;
    const elapsed = Number.isFinite(startMs) && Number.isFinite(endMs) ? Math.max(0, Math.round((endMs - startMs) / 1000)) : null;
    let activity = null;
    if (row.sessionId && row.workDir) activity = lastActivity({ workDir: row.workDir, sessionId: row.sessionId, home: activityHome });
    return {
      status: row.status, running, started: row.started, finished: row.finished, elapsed_seconds: elapsed,
      pid_alive: running ? pidAlive(row.pid) : false, activity,
      log_tail: tailLog(row.log, { allowedDir: path.join(config.focusRoot, 'tasks', slug) }),
    };
  }

  function health() {
    const dates = store.snapshotDates(config.device);
    return {
      device: config.device,
      interactive_agents: ['claude', 'codex', 'grok'],
      last_snapshot_date: dates.at(-1) ?? null,
      gap_count: store.gapCount(config.device),
      task_count: store.tasks().length,
      last_tick_at: status.lastTickAt ? status.lastTickAt.toISOString() : null,
      cache_age_seconds: status.lastTickAt ? Math.round((now().getTime() - status.lastTickAt.getTime()) / 1000) : null,
      last_error: status.lastError,
      malformed_count: status.malformed,
      mirror_error: status.mirrorError,
      stalled_count: [...status.live].filter(slug =>
        buildThread({ store, device: config.device, slug, live: true, now: now(), stallMs: config.tunables.nudge_stall_seconds * 1000 }).stalled,
      ).length,
      ...poller.status(),
      notify_error: notifier.status().last_error,
      sync: sync ? sync.status() : { status: 'not configured' },
    };
  }

  const record = (kind, subject, payload, eventTime) => {
    const e = makeEvent({ device: config.device, kind, subject, payload, recordedAt: now().toISOString(), eventTime });
    appendEvent(config.dataDir, e);
    store.apply(e);
    sync?.noteChange();
  };

  // Actions that change focusflow run one at a time, so two captures can never pick
  // the same slug.
  let queue = Promise.resolve();
  const serial = fn => {
    const p = queue.then(fn);
    queue = p.then(() => {}, () => {});
    return p;
  };

  const previews=previewCache();
  const agents=readiness||agentService(config);
  let engine;
  const runFocusCmd = (args, timeoutMs) =>
    focusRun(args, { env: focusEnv({ focusBin: config.focusBin, terminalApp: config.terminalApp }), timeoutMs });

  const poller = createPoller({
    config, store, runFocusCmd, record, now,
    notify: arrivals => notifier.notify(arrivals),
    isLocked: () => !!sync?.treeLocked,
  });

  const threadResponse = slug => {
    const t = store.getTask(slug);
    const live = status.live.has(slug);
    let workDir = null;
    try { workDir = readWorkDir({ slug }) ?? null; } catch { /* the confirmation just omits it */ }
    return {
      ...buildThread({ store, device: config.device, slug, live, now: now(), stallMs: config.tunables.nudge_stall_seconds * 1000 }),
      live, working: status.working.has(slug), status: t.status, archived: !!t.archived, work_dir: workDir,
      has_session: !!t.has_session, harness: t.harness ?? null, ever_headless: store.everHeadless(slug),
    };
  };

  // Start (backlog), Resume (in progress), Focus (live) or Reopen (done). Start/Resume/Focus
  // open a terminal because the user clicked them; what happens there is up to focusflow, and its
  // output or error is relayed as is. Reopen only moves the task back to in-progress (its session
  // id is kept) and NEVER opens a terminal: messages are answered headlessly, and a terminal is
  // only opened when the user asks for one (Resume).
  async function openTask(slug, harness) {
    if (harness !== undefined && !['claude', 'codex', 'grok'].includes(harness)) throw new HttpError(400, 'unknown agent');
    if (typeof slug !== 'string' || !SLUG.test(slug)) throw new HttpError(400, 'bad slug');
    refresh();
    const t = store.getTask(slug);
    if (!t) throw new HttpError(404, 'no such task');
    if (t.archived) throw new HttpError(409, 'archived tasks cannot be opened');
    if(config.enforceReadiness && t.status!=='done' && !status.live.has(slug))await agents.requireReady(harness||t.harness||'claude');
    const acted = noteActed(slug, ['question', 'stalled', 'failed', 'review']);
    const action = t.status === 'done' ? 'reopen' : status.live.has(slug) ? 'focus' : t.status === 'backlog' ? 'start' : 'resume';
    let result;
    try {
      if (action === 'reopen') {
        await runFocusCmd(['update', 'task', slug, '--status', 'in-progress'], FOCUSFLOW_DO_TIMEOUT_MS);
        result = { ok: true, action, output: 'Reopened. No terminal was opened: send a message to continue it headlessly, or use Resume to open a terminal.' };
      } else {
        const r = await runFocusCmd(['do', slug, ...(harness ? ['--harness', harness] : [])], FOCUSFLOW_DO_TIMEOUT_MS);
        result = { ok: true, action, output: r.stdout.trim() };
      }
    } catch (err) {
      result = { ok: false, action, error: err.message };
    }
    record('open.requested', `task:${slug}`, { slug, action, ok: result.ok, ...(result.ok ? {} : { error: result.error }) });
    if (result.ok) acted();
    refresh();
    return result;
  }

  // Queue: the message goes onto focusflow's bus for the task; the reply arrives through the poller.
  async function sendQueue(slug, text, extra = {}) {
    let r;
    try {
      r = await runFocusCmd(['message', `user/${slug}`, queueBody(text)], 15000);
    } catch (err) {
      throw new HttpError(502, err.message);
    }
    const focusId = parseFocusId(r.stdout);
    record('message.sent', `task:${slug}`, { slug, text, mode: 'queue', flow_id: focusId, ok: true });
    return { ok: true, mode: 'queue', flow_id: focusId, ...extra };
  }

  async function sendMessageCore(slug, body) {
    const c = checkText(body.text);
    if (!c.ok) throw new HttpError(400, c.error);
    if (body.mode !== 'codex' && body.mode !== 'queue' && body.mode !== 'headless') throw new HttpError(400, 'mode must be queue or headless');
    refresh();
    const t = store.getTask(slug);
    if (!t) throw new HttpError(404, 'no such task');
    if (t.archived) throw new HttpError(409, 'archived tasks cannot receive messages');
    if (t.status === 'done') throw new HttpError(409, 'done tasks cannot receive messages');
    if (body.mode === 'codex') {
      if (t.harness !== 'codex') throw new HttpError(409, 'This task has changed agents. Reload before sending.');
      if(config.enforceReadiness)await agents.requireReady('codex');
      let r;
      try { r = await runFocusCmd(['do', slug, '--queue', '--with', c.text], 30000); }
      catch (err) { throw new HttpError(502, err.message); }
      record('message.sent', `task:${slug}`, { slug, text: c.text, mode: 'queue', ok: true });
      return { ok: true, mode: 'codex', output: r.stdout.trim() };
    }
    if (body.mode === 'queue') return sendQueue(slug, c.text);

    if (body.confirm !== true) throw new HttpError(400, 'headless runs need confirm: true');
    // A project can turn background runs off: then the message waits for the next terminal session.
    if (t.project) {
      let proj = null;
      try { proj = readProjectsFull().find(p => p.slug === t.project) ?? null; } catch { /* unknown: allowed */ }
      if (proj && proj.runs && proj.runs.on === false) {
        return sendQueue(slug, c.text, { downgraded: true, note: 'Background runs are off for this project, so the message will wait until you open the task in a terminal.' });
      }
    }
    // A live session would be answering already; do not start a second, unattended one.
    if (status.live.has(slug)) {
      return sendQueue(slug, c.text, { downgraded: true, note: 'The task is live, so the message was queued instead of starting a headless run.' });
    }
    // Every background run goes through focusflow (`do --auto`): it starts a fresh session or resumes the
    // existing one, records the run (so it shows as working, can be stopped, and is flagged when it goes
    // quiet or fails), and remembers what the human said. Only claude sessions can be resumed this way.
    if (t.has_session && t.harness !== 'claude') {
      throw new HttpError(409, `focusflow cannot continue a "${t.harness ?? 'unknown'}" session in the background yet. It was saved for later instead: open the task in a terminal to get the answer.`);
    }
    let error = null;
    try {
      if(config.enforceReadiness)await agents.requireReady('claude');
      await runFocusCmd(['do', slug, '--auto', '--with', headlessBody(c.text)], FOCUSFLOW_DO_TIMEOUT_MS);
    } catch (err) {
      error = err.message;
    }
    record('message.sent', `task:${slug}`, { slug, text: c.text, mode: 'headless', via: t.has_session ? 'resume' : 'auto', ok: error === null, ...(error === null ? {} : { error }) });
    refresh();
    if (error !== null) throw new HttpError(502, error);
    return { ok: true, mode: 'headless' };
  }

  // A reply from anywhere (a notification, the menu bar): it goes to the open terminal session if there is
  // one, otherwise the task gets back to work in the background.
  async function reply(slug, body) {
    const t = store.getTask(slug);
    const background = !status.live.has(slug) && (!t.has_session || t.harness === 'claude');
    return sendMessage(slug, background ? { text: body.text, mode: 'headless', confirm: true } : { text: body.text, mode: 'queue' });
  }

  // ---- review: proof of work, and "request changes" (the judgement loop) ----
  async function proofOfWork(slug) {
    const t = store.getTask(slug);
    let workDir = null;
    try { workDir = readWorkDir({ slug }) ?? null; } catch { /* no folder to inspect */ }
    const since = t.session_started || t.created_at;
    const [git, rules] = await Promise.all([
      gitSince({ workDir, since }).catch(() => null),
      runFocusCmd(['memories', '--json'], 10000).then(r => JSON.parse(r.stdout || '[]')).catch(() => []),
    ]);
    const dir = path.join(config.focusRoot, 'tasks', slug, 'updates');
    let note = null;
    try {
      const f = fs.readdirSync(dir).filter(x => x.endsWith('.md')).sort().at(-1);
      if (f) note = { file: f, text: (readText(path.join(dir, f)) ?? '').slice(0, 1500) };
    } catch { /* no notes */ }
    return {
      summary: latestSummary(store.thread(config.device, slug)),
      note, git, since, work_dir: workDir,
      rules: rules.filter(m => m.kind === 'rule' && (m.scope === 'global' || (t.project && m.project === t.project))),
    };
  }

  // The human says what is not right yet. Optionally that becomes a house rule for the project (or
  // everywhere), so no future session makes the same mistake; then the feedback goes to the task, which
  // gets back to work (in its open terminal, or in the background).
  async function requestChanges(slug, body) {
    const t = store.getTask(slug);
    if (t.archived) throw new HttpError(409, 'archived tasks cannot be changed');
    if (!['review', 'in-progress', 'paused'].includes(t.status)) throw new HttpError(409, `only work in review can be sent back, this one is ${t.status}`);
    const fb = checkText(body.feedback);
    if (!fb.ok) throw new HttpError(400, fb.error);
    if (fb.text.length > 350) throw new HttpError(400, 'Keep the feedback under 350 characters; put detail in the brief.');
    let rule = null;
    if (body.rule !== undefined && body.rule !== null && body.rule !== '') {
      const r = checkText(body.rule);
      if (!r.ok) throw new HttpError(400, `rule: ${r.error}`);
      const scope = body.rule_scope === 'global' || !t.project ? ['--global'] : ['--project', t.project];
      try { rule = JSON.parse((await runFocusCmd(['remember', r.text, '--kind', 'rule', ...scope, '--json'], 10000)).stdout); }
      catch (err) { throw new HttpError(502, `could not save the rule: ${err.message}`); }
    }
    const acted = noteActed(slug, ['review']);
    const text = `Changes requested: ${fb.text}`;
    const live = status.live.has(slug);
    const background = !live && (!t.has_session || t.harness === 'claude');
    const sent = await sendMessageCore(slug, background ? { text, mode: 'headless', confirm: true } : { text, mode: 'queue' });
    if (!background && t.status === 'review') {
      try { await runFocusCmd(['update', 'task', slug, '--status', 'in-progress'], 15000); refresh(); } catch { /* the stage catches up when the session answers */ }
    }
    record('review.changes_requested', `task:${slug}`, { slug, has_rule: !!rule, rule_scope: rule?.scope ?? null });
    acted();
    return { ok: true, mode: sent.mode, rule };
  }

  // From a project coordinator's chat, `fanout` also tells every open subtask of that project.
  async function sendMessage(slug, body) {
    const acted = noteActed(slug, ['question', 'stalled', 'failed']);
    const r = await sendMessageCore(slug, body);
    acted();
    if (body.fanout === true) {
      const t = store.getTask(slug);
      if (t?.kind === 'project_agent' && t.project) {
        try { await runFocusCmd(['project', 'message', t.project, String(body.text).trim(), '--subtasks-only'], 15000); r.fanned_out = true; } catch (err) {
          throw new HttpError(502, `sent to the coordinator, but the fan-out failed: ${err.message}`);
        }
      }
    }
    return r;
  }

  // Local read state comes first (it is the truth); telling focusflow is best effort.
  async function markRead(slug) {
    const covered = store.unreadIncoming(config.device, slug);
    if (!covered.length) return { ok: true, marked: 0 };
    record('message.read', `task:${slug}`, { slug, through: covered.at(-1).at });
    for (const m of covered) {
      try { await runFocusCmd(['inbox', 'read', m.flow_id], 10000); } catch { /* focusflow may have dropped the row */ }
    }
    return { ok: true, marked: covered.length };
  }

  // The "+ New project" form: name, priority and an existing directory. Focusflow needs a work_dir,
  // and creating one on disk is out of scope, so a missing path is refused here.
  function validateNewProject(input) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new HttpError(400, 'new_project must be an object');
    let name;
    try { name = validateName(input.name); } catch (err) {
      throw new HttpError(400, `project ${err instanceof CaptureError ? err.message : 'name is invalid'}`);
    }
    const priority = input.priority ?? 'medium';
    if (!PRIORITIES.includes(priority)) throw new HttpError(400, 'project priority must be high, medium or low');
    const dir = input.work_dir;
    // eslint-disable-next-line no-control-regex
    if (typeof dir !== 'string' || !path.isAbsolute(dir) || /[\u0000-\u001f\u007f]/.test(dir)) {
      throw new HttpError(400, 'project work_dir must be an absolute path');
    }
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch { /* falls through to the error below */ }
    if (!isDir) throw new HttpError(400, `project work_dir "${dir}" is not an existing directory`);
    return { name, priority, workDir: dir };
  }

  async function captureTask(body) {
    let name;
    try { name = validateName(body.name); } catch (err) {
      throw new HttpError(400, err instanceof CaptureError ? err.message : 'bad name');
    }
    const priority = body.priority ?? 'medium';
    if (!PRIORITIES.includes(priority)) throw new HttpError(400, 'priority must be high, medium or low');
    if (body.stage !== undefined && body.stage !== 'next' && body.stage !== 'backlog') throw new HttpError(400, 'stage must be next or backlog');
    const note = body.note ?? '';
    if (typeof note !== 'string') throw new HttpError(400, 'note must be text');
    if (note.length > MAX_NOTE) throw new HttpError(400, `note must be at most ${MAX_NOTE} characters`);
    let project = null;
    const hasProject = body.project !== undefined && body.project !== null && body.project !== '';
    const hasNewProject = body.new_project !== undefined && body.new_project !== null;
    if (hasProject && hasNewProject) throw new HttpError(400, 'pick either an existing project or a new one, not both');
    const newProject = hasNewProject ? validateNewProject(body.new_project) : null;
    if (hasProject) {
      if (typeof body.project !== 'string' || !SLUG.test(body.project)) throw new HttpError(400, 'bad project');
      let known;
      try { known = readProjects(); } catch (err) { throw new HttpError(502, `cannot read focusflow projects: ${err.message}`); }
      if (!known.some(p => p.slug === body.project)) throw new HttpError(400, `unknown project "${body.project}"`);
      project = body.project;
    }

    // The project comes first; if it fails no task is attempted. If the task then fails, the
    // project stays (nothing is rolled back) and the error names it so a retry can reuse it.
    if (newProject) {
      let known;
      try { known = readProjects(); } catch (err) { throw new HttpError(502, `cannot read focusflow projects: ${err.message}`); }
      const projectSlug = uniqueSlug(slugify(newProject.name, 'project'), new Set(known.map(p => p.slug)));
      try {
        await runFocusCmd(['add', 'project', newProject.name, '--slug', projectSlug, '--work-dir', newProject.workDir, '--priority', newProject.priority], 15000);
      } catch (err) {
        throw new HttpError(502, err.message);
      }
      project = projectSlug;
      record('project.created', `project:${project}`, { slug: project, name: newProject.name, priority: newProject.priority, work_dir: newProject.workDir });
    }

    refresh();
    const slug = uniqueSlug(slugify(name), new Set(store.tasks().map(t => t.slug)));
    const args = ['add', 'task', name, '--slug', slug, ...(project ? ['--project', project] : []), '--priority', priority];
    try {
      await runFocusCmd(args, 15000);
    } catch (err) {
      if (newProject) throw new HttpError(502, `project "${project}" was created, but the task was not: ${err.message}`, { project });
      throw new HttpError(502, err.message);
    }

    // Replace focusflow's placeholder brief with the thin brief. Never overwrite real content.
    let briefWritten = false;
    let warning = null;
    const briefPath = path.join(config.focusRoot, 'tasks', slug, 'brief.md');
    try {
      const existing = readText(briefPath);
      if (existing === null || isStubBrief(existing, name)) {
        const workDir = readWorkDir({ slug }) ?? '(set by focusflow)';
        const tmp = `${briefPath}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, thinBrief({ name, note, workDir }));
        fs.renameSync(tmp, briefPath);
        briefWritten = true;
      } else {
        warning = 'the new task\'s brief already had content, so it was left as is';
      }
    } catch (err) {
      warning = `task created but the brief was not written: ${err.message}`;
    }

    record('capture.created', `task:${slug}`, { slug, name, project, priority, has_note: note.trim() !== '', brief_written: briefWritten });
    refresh();

    // Quick-add: the new task goes straight to Next (the queue), not the backlog.
    let staged = null;
    if (body.stage === 'next') {
      try { await runFocusCmd(['next', slug], 15000); staged = 'next'; refresh(); } catch (err) { warning = warning ?? `added, but could not move it to Next: ${err.message}`; }
    }

    const result = { slug, project, stage: staged ?? 'backlog', brief_written: briefWritten, warning, opened: false };
    if (body.open === true) {
      const o = await openTask(slug);
      result.opened = o.ok;
      if (!o.ok) result.open_error = o.error;
    }
    return result;
  }

  // ---- stages, pause, approve ----
  const TASK_ACTIONS = {
    pause: { from: ['backlog', 'next', 'in-progress', 'review'], args: slug => ['pause', slug] },
    next: { from: ['backlog', 'paused', 'in-progress', 'review'], args: slug => ['next', slug] },
    review: { from: ['next', 'in-progress', 'paused'], args: slug => ['review', slug] },
    unpause: { from: ['paused', 'done', 'review', 'next', 'backlog'], args: slug => ['update', 'task', slug, '--status', 'in-progress'] },
    backlog: { from: ['next', 'paused', 'in-progress', 'review'], args: slug => ['update', 'task', slug, '--status', 'backlog'] },
    archive: { from: STAGE_LIST(), args: slug => ['archive', `task/${slug}`] },
    unarchive: { from: STAGE_LIST(), args: slug => ['unarchive', `task/${slug}`], archivedOnly: true },
  };
  function STAGE_LIST() { return ['backlog', 'next', 'in-progress', 'paused', 'review', 'done']; }

  async function taskAction(slug, body) {
    const t = store.getTask(slug);
    if (!t) throw new HttpError(404, 'no such task');
    const action = body.action;
    const acted = noteActed(slug, action === 'approve' ? ['review'] : []);
    if (action !== 'approve' && !Object.hasOwn(TASK_ACTIONS, action)) throw new HttpError(400, 'unknown action');
    if (t.archived && action !== 'unarchive') throw new HttpError(409, 'archived tasks can only be unarchived');
    if (t.kind === 'project_agent' && ['approve', 'review', 'archive'].includes(action)) throw new HttpError(409, 'a project coordinator is permanent');
    let args;
    let detached = false;
    if (action === 'approve') {
      if (!['review', 'in-progress', 'paused'].includes(t.status)) throw new HttpError(409, `only work in review (or in progress) can be approved, this one is ${t.status}`);
      args = ['done', slug];
      detached = true; // `done` runs a KB sweep that can take minutes; the status flips first
    } else {
      const spec = TASK_ACTIONS[action];
      if (action === 'unarchive' ? !t.archived : !spec.from.includes(t.status)) {
        throw new HttpError(409, action === 'unarchive' ? 'this task is not archived' : `cannot ${action} a task that is ${t.status}`);
      }
      args = spec.args(slug);
    }
    let output = '';
    try {
      if (detached) {
        await focusRunDetached(args, { env: focusEnv({ focusBin: config.focusBin, terminalApp: config.terminalApp }) });
        await new Promise(r => setTimeout(r, config.tunables.approve_settle_ms ?? 1500));
        output = 'Approved. Closing out (the knowledge-base sweep finishes in the background).';
      } else {
        output = (await runFocusCmd(args, FOCUSFLOW_DO_TIMEOUT_MS)).stdout.trim();
      }
    } catch (err) {
      record('task.action', `task:${slug}`, { slug, action, ok: false, error: err.message });
      throw new HttpError(502, err.message);
    }
    record('task.action', `task:${slug}`, { slug, action, ok: true });
    refresh();
    acted();
    return { ok: true, action, output };
  }

  // ---- projects ----
  const projectOr404 = slug => {
    if (typeof slug !== 'string' || !SLUG.test(slug)) throw new HttpError(400, 'bad project slug');
    let all;
    try { all = readProjectsFull(); } catch (err) { throw new HttpError(502, `cannot read focusflow projects: ${err.message}`); }
    const p = all.find(x => x.slug === slug);
    if (!p) throw new HttpError(404, 'no such project');
    return p;
  };

  const everyOk = v => typeof v === 'string' && /^[1-9]\d{0,3}[mhdw]$/.test(v);

  async function projectAction(slug, body) {
    const p = projectOr404(slug);
    const a = body.action;
    let args;
    switch (a) {
      case 'pause': args = ['pause', `project/${slug}`]; break;
      case 'archive': if (p.archived) throw new HttpError(409, 'already archived'); args = ['archive', `project/${slug}`]; break;
      case 'unarchive': if (!p.archived) throw new HttpError(409, 'not archived'); args = ['unarchive', `project/${slug}`]; break;
      case 'unschedule': args = ['project', 'unschedule', slug]; break;
      case 'runs': {
        args = ['project', 'runs', slug];
        if (body.on === true) args.push('--on'); else if (body.on === false) args.push('--off');
        if (body.limit_minutes === null || body.limit_minutes === 0) args.push('--no-limit');
        else if (body.limit_minutes !== undefined) {
          if (!Number.isInteger(body.limit_minutes) || body.limit_minutes < 1 || body.limit_minutes > 1440) throw new HttpError(400, 'limit_minutes must be 1 to 1440, or null for none');
          args.push('--limit', String(body.limit_minutes));
        }
        if (args.length === 3) throw new HttpError(400, 'say on, off, or a limit');
        break;
      }
      case 'ensure-agent': {
        if (p.archived) throw new HttpError(409, 'archived projects cannot be opened');
        return { ok: true, action: a, agent: await ensureAgent(slug) };
      }
      case 'schedule':
        if(config.enforceReadiness)await agents.requireReady('claude');
        if (!everyOk(body.every ?? '1d')) throw new HttpError(400, 'every must look like 12h, 1d or 1w');
        args = ['project', 'schedule', slug, '--every', body.every ?? '1d'];
        break;
      case 'open-agent': {
        // The user asked for a terminal on the project's coordinator session: that is the one place a
        // project action opens one.
        if (p.archived) throw new HttpError(409, 'archived projects cannot be opened');
        const agent = await ensureAgent(slug);
        const o = await openTask(agent);
        if (!o.ok) throw new HttpError(502, o.error);
        return { ok: true, action: a, agent, output: o.output };
      }
      default: throw new HttpError(400, 'unknown action');
    }
    if (p.archived && a !== 'unarchive') throw new HttpError(409, 'archived projects can only be unarchived');
    let output;
    try { output = (await runFocusCmd(args, FOCUSFLOW_DO_TIMEOUT_MS)).stdout.trim(); } catch (err) {
      record('project.action', `project:${slug}`, { slug, action: a, ok: false, error: err.message });
      throw new HttpError(502, err.message);
    }
    record('project.action', `project:${slug}`, { slug, action: a, ok: true });
    refresh();
    return { ok: true, action: a, output };
  }

  async function ensureAgent(slug) {
    let out;
    try { out = (await runFocusCmd(['project', 'agent', slug], 15000)).stdout; } catch (err) { throw new HttpError(502, err.message); }
    const agent = out.trim().split('\n').at(-1).trim();
    if (!SLUG.test(agent)) throw new HttpError(502, 'focusflow did not return the coordinator task');
    refresh();
    return agent;
  }

  // A project-level message goes to the project's coordinator session (created on first use), which
  // decides whether it belongs to an existing subtask or needs a new one. `fanout` also tells every
  // open subtask directly.
  async function projectMessage(slug, body) {
    const p = projectOr404(slug);
    if (p.archived) throw new HttpError(409, 'archived projects cannot receive messages');
    const c = checkText(body.text);
    if (!c.ok) throw new HttpError(400, c.error);
    const agent = await ensureAgent(slug);
    const r = await sendMessage(agent, { text: c.text, mode: body.mode, confirm: body.confirm });
    let fanned = false;
    if (body.fanout === true) {
      try {
        await runFocusCmd(['project', 'message', slug, c.text, '--subtasks-only'], 15000);
        fanned = true;
      } catch (err) {
        throw new HttpError(502, `sent to the coordinator, but the fan-out failed: ${err.message}`);
      }
    }
    return { ...r, agent, fanned_out: fanned };
  }

  // One native folder dialog at a time; a second click while one is open just says so.
  let picking = false;
  async function pickFolderNow(body) {
    if (picking) throw new HttpError(409, 'a folder dialog is already open');
    const start = typeof body.start === 'string' ? body.start : undefined;
    const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, 120) : undefined;
    picking = true;
    try { return await pickFolder({ start, prompt }); } catch (err) { throw new HttpError(502, err.message); } finally { picking = false; }
  }

  async function newProject(body) {
    const np = validateNewProject(body);
    let known;
    try { known = readProjectsFull(); } catch (err) { throw new HttpError(502, `cannot read focusflow projects: ${err.message}`); }
    const slug = uniqueSlug(slugify(np.name, 'project'), new Set(known.map(x => x.slug)));
    try {
      await runFocusCmd(['add', 'project', np.name, '--slug', slug, '--work-dir', np.workDir, '--priority', np.priority], 15000);
    } catch (err) { throw new HttpError(502, err.message); }
    record('project.created', `project:${slug}`, { slug, name: np.name, priority: np.priority, work_dir: np.workDir });
    return { ok: true, slug };
  }

  // A draft subtask: created in the backlog and left there — nothing starts.
  async function draftSubtask(slug, body) {
    projectOr404(slug);
    return captureTask({ name: body.name, priority: body.priority, project: slug, open: false });
  }

  function buildOverviewNow() {
    const tasks = store.tasks().map(view);
    return buildOverview({ tasks, projects: readProjectsFull(), owners: safeOwners() });
  }
  const safeOwners = () => { try { return readOwners(); } catch { return []; } };

  // ---- stats, search, health (all through the focusflow CLI) ----
  const cache = new Map();
  async function cached(key, ttlMs, fn) {
    const hit = cache.get(key);
    if (hit && now().getTime() - hit.at < ttlMs) return hit.value;
    const value = await fn();
    cache.set(key, { at: now().getTime(), value });
    return value;
  }
  const parseJsonOut = (text, what) => {
    try { return JSON.parse(text); } catch { throw new HttpError(502, `focusflow ${what} returned output that is not JSON`); }
  };

  async function statsNow(since) {
    if (!/^(all|\d{1,3}d)$/.test(since)) throw new HttpError(400, 'since must be all or like 30d');
    return cached(`stats:${since}`, 30000, async () => {
      try { return parseJsonOut((await runFocusCmd(['stats', '--json', '--since', since], 60000)).stdout, 'stats'); } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(502, err.message);
      }
    });
  }

  async function searchNow(q) {
    if (typeof q !== 'string' || q.trim() === '' || q.length > 100) throw new HttpError(400, 'q must be 1-100 characters');
    if (q.trim().startsWith('-')) throw new HttpError(400, 'q must not start with "-"');
    try { return { hits: parseJsonOut((await runFocusCmd(['search', q.trim(), '--json', '--limit', '30'], 20000)).stdout, 'search') }; } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, err.message);
    }
  }

  async function doctorNow() {
    return cached('doctor', 60000, async () => {
      let out;
      try { out = (await runFocusCmd(['doctor', '--json'], 60000)).stdout; } catch (err) {
        if (!err.stdout) throw new HttpError(502, err.message); // doctor exits 1 on a FAIL but still prints its findings
        out = err.stdout;
      }
      const findings = parseJsonOut(out, 'doctor');
      const count = lvl => findings.filter(f => f.level === lvl).length;
      return { ok: count('fail') === 0, warn: count('warn'), fail: count('fail'), problems: findings.filter(f => f.level !== 'ok') };
    });
  }

  async function handle(req, res) {
    const port = req.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!hosts.includes(req.headers.host)) return fail(res, 403, 'bad host');
    if (req.headers.origin !== undefined && !hosts.some(h => req.headers.origin === `http://${h}`)) return fail(res, 403, 'bad origin');

    const { pathname } = new URL(req.url, 'http://localhost');

    if (!pathname.startsWith('/api/')) {
      if(pathname.startsWith('/preview/') && req.method==='GET'){
        const html=previews.take(pathname);
        if(!html)return fail(res,404,'Preview expired');
        return send(res,200,html,'text/html; charset=utf-8',{'content-security-policy':"sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline' data:; img-src data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"});
      }
      if (pathname.startsWith('/ui/')) {
        if (req.method !== 'GET') return fail(res, 405, 'method not allowed', { allow: 'GET' });
        return serveUi(res, pathname);
      }
      const entry = STATIC[pathname];
      if (!entry) return fail(res, 404, 'not found');
      if (req.method !== 'GET') return fail(res, 405, 'method not allowed', { allow: 'GET' });
      let body = readText(path.join(PUBLIC_DIR, entry[0]));
      return body === null ? fail(res, 404, 'not found') : send(res, 200, body, entry[1]);
    }

    if (!tokenOk(req.headers['x-focusflow-token'], config.token)) return fail(res, 401, 'missing or wrong token');

    const need = (method) => {
      if (req.method === method) return true;
      fail(res, 405, 'method not allowed', { allow: method });
      return false;
    };

    if(pathname==='/api/scheduler'){
      if(req.method==='GET')return json(res,200,{status:(await runFocusCmd(['owner','scheduler','status'],10000)).stdout.trim()});
      if(!need('POST'))return;
      const {action}=await readJson(req);
      if(!['install','uninstall'].includes(action))return fail(res,400,'Unknown scheduler action');
      if(action==='install')await agents.requireReady('claude');
      const r=await serial(()=>runFocusCmd(['owner','scheduler',action],30000));
      return json(res,200,{output:r.stdout});
    }
    if(pathname==='/api/login-items'){
      if(!need('POST'))return;
      await readJson(req);
      await new Promise((resolve,reject)=>{
        const c=spawn('/usr/bin/open',['x-apple.systempreferences:com.apple.LoginItems-Settings.extension']);
        c.on('error',reject);c.on('close',code=>code?reject(Error('Open Login Items in System Settings.')):resolve());
      });
      return json(res,200,{ok:true});
    }
    if(pathname==='/api/agents'){
      if(req.method==='GET')return json(res,200,{agents:await agents.all(req.url.includes('fresh=1'))});
      if(!need('POST'))return;
      const body=await readJson(req);
      try{
        await agents.connect(body.agent,body.action);
        return json(res,200,{ok:true});
      }catch(e){return fail(res,400,'Could not open the provider. Check terminal permissions or run its sign-in command manually.')}
    }
    if(pathname==='/api/backup'){
      if(!need('POST'))return;
      await readJson(req);
      await serial(()=>runFocusCmd(['backup'],120000));
      return json(res,200,{ok:true});
    }
    if (pathname === '/api/studio/attachment') {
      if (!need('POST')) return;
      const { name, content } = await readJson(req, 12 * 1024 * 1024);
      if (
        typeof name !== 'string' ||
        typeof content !== 'string' ||
        !content.length ||
        /[^a-zA-Z0-9+/=]/.test(content)
      )
        return fail(res, 400, 'Invalid attachment');
      const folder = path.join(config.focusRoot, 'attachments');
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
      const file = path.join(
        folder,
        crypto.randomUUID() + '-' + name.replace(/[^a-z0-9._-]/gi, '_').slice(-96),
      );
      fs.writeFileSync(file, Buffer.from(content, 'base64'), { flag: 'wx', mode: 0o600 });
      return json(res, 200, { file });
    }
    if (pathname === '/api/studio') {
      const update = (slug, args) =>
        serial(async () => {
          await runFocusCmd(['update', 'task', slug, ...args], 15000);
          refresh();
        });
      engine ??= studio({
        readiness:agents,
        pinned:async(slug,project)=>{
          const r=await runFocusCmd(['memories','--all','--json'],10000);
          return (JSON.parse(r.stdout)||[]).filter(m=>m.pinned&&m.status==='active'&&(m.scope==='global'||(m.scope==='project'&&project&&m.project===project)||(m.scope==='task'&&m.task===slug))).map(m=>m.body).join('\n').slice(0,6000);
        },
        config,
        task: (slug) => {
          const t = store.getTask(slug);
          return t && view(t);
        },
        projects: readProjectsFull,
        dir: (slug) => readWorkDir({ slug }),
        create: (body) => serial(() => captureTask(body)),
        update,
        history: async (slug) =>
          JSON.parse((await runFocusCmd(['transcript', slug, '--json'], 30000)).stdout),
      });
      if (req.method === 'GET') {
        const params = new URL(req.url, 'http://localhost').searchParams;
        const slug = params.get('slug');
        if (params.get('q'))
          return json(res, 200, { matches: engine.search(params.get('q').slice(0, 200)) });
        const turns = slug ? engine.turns(slug) : [];
        return json(res, 200, {
          jobs: engine.jobs(),
          turns,
          files: previewFiles(turns),
          assignments: slug ? engine.assignments(slug) : [],
          available: engine.available(),
        });
      }
      if (!need('POST')) return;
      const body = await readJson(req);
      const { slug, op } = body;
      if (!SLUG.test(slug) || !store.getTask(slug)) return fail(res, 404, 'Unknown task');
      if (op === 'preview' || op === 'terminal' || op === 'handoff') {
        const task = store.getTask(slug);
        if (task.archived) return fail(res, 409, 'Archived task');
        const cwd =
          readWorkDir({ slug }) || readProjectsFull().find((p) => p.slug === task.project)?.work_dir;
        if (op === 'preview') {
          if (!cwd || !previewFiles(engine.turns(slug)).includes(body.file))
            return fail(res, 400, 'Unknown preview');
          try {
            return json(res, 200, { url: previews.put(bundlePreview(cwd, body.file)) });
          } catch {
            return fail(res, 400, 'Preview requires local HTML and relative JS or CSS files under 6 MB');
          }
        }
        if (op === 'handoff') {
          try {
            await engine.handoff(slug);
          } catch (e) {
            return fail(res, 409, e.message);
          }
        }
        return serial(async () => {
          refresh();
          const job = engine.jobs().find((j) => j.slug === slug);
          if (job?.state === 'running')
            return fail(res, 409, 'Stop the run or wait for it to finish before resuming');
          const native = job && !status.live.has(slug) ? engine.session(slug, cwd) : null;
          const args = ['do', slug, '--terminal'];
          if (native)
            args.push('--harness', native.agent, '--native-id', native.sid, '--native-dir', native.cwd);
          try {
            if(!status.live.has(slug))await agents.requireReady(native?.agent||task.harness||'claude');
            const result = await runFocusCmd(args, 30000);
            refresh();
            return json(res, 200, { output: result.stdout.trim() });
          } catch (e) {
            return fail(res, 409, e.message);
          }
        });
      }
      if (op === 'read' && Number.isSafeInteger(body.at)) engine.read(slug, body.at);
      else if (op === 'stop') engine.stop(slug);
      else if (op === 'start') {
        try {
          await engine.start(body);
        } catch (e) {
          return fail(res, 409, e.message);
        }
      } else {
        if (engine.jobs().some((j) => j.slug === slug && j.state === 'running'))
          return fail(res, 409, 'Stop the run first');
        if (op === 'done' || op === 'reopen')
          await update(slug, ['--status', op === 'done' ? 'done' : 'in-progress']);
        else if (
          op === 'move' &&
          (body.project === null || readProjects().some((p) => p.slug === body.project))
        )
          await update(slug, body.project ? ['--project', body.project] : ['--clear-project']);
        else return fail(res, 400, 'Invalid action');
      }
      return json(res, 200, { ok: true });
    }
    if (pathname === '/api/inbox') {
      if (!need('GET')) return;
      return json(res, 200, buildInbox({ store, device: config.device, live: status.live }));
    }
    if (pathname === '/api/needs-you') {
      if (!need('GET')) return;
      if (req.headers['x-focusflow-client'] === 'mac-app') appSeenAt = now().getTime();
      const quietSpec =
        config.tunables.quiet_hours === undefined ? '22:00-08:00' : config.tunables.quiet_hours;
      const needs = needsYou();
      if (engine && req.headers['x-focusflow-client'] === 'mac-app') {
        const updates = engine
          .unread()
          .map((j) => ({
            key: 'studio:' + j.slug,
            fp: String(j.at),
            slug: j.slug,
            kind: 'result',
            name: store.getTask(j.slug)?.name || j.slug,
            detail: j.state === 'blocked' ? 'Run stopped. Open for details.' : j.info,
          }));
        needs.items = [...updates, ...needs.items];
      }
      return json(res, 200, {
        ...needs,
        notify: {
          enabled: config.tunables.notifications !== false,
          quiet: inQuietHours(now(), quietSpec),
        },
      });
    }
    if (pathname === '/api/memories') {
      if (!need('GET')) return;
      const q = new URL(req.url, 'http://localhost').searchParams;
      const args = ['memories', '--json'];
      for (const k of ['task', 'project']) {
        const v = q.get(k);
        if (v !== null) { if (!SLUG.test(v)) return fail(res, 400, `bad ${k}`); args.push(`--${k}`, v); }
      }
      if (q.get('global') === '1') args.push('--global');
      if (q.get('all') === '1') args.push('--all');
      let out;
      try { out = await runFocusCmd(args, 10000); } catch (err) { return fail(res, 502, err.message); }
      let memories;
      try { memories = JSON.parse(out.stdout || '[]'); } catch { return fail(res, 502, 'focusflow memories returned something unexpected'); }
      return json(res, 200, { memories });
    }
    const mm = /^\/api\/memories\/([0-9a-f]{8})\/(pin|unpin|promote|restore|forget)$/.exec(pathname);
    if (mm) {
      if (!need('POST')) return;
      try {
        const out = await serial(() => runFocusCmd(['memory', mm[2], mm[1]], 10000));
        return json(res, 200, { ok: true, output: out.stdout.trim() });
      } catch (err) { return fail(res, 502, err.message); }
    }
    if (pathname === '/api/memories/new') {
      if (!need('POST')) return;
      const body = await readJson(req);
      const c = checkText(body.text);
      if (!c.ok) return fail(res, 400, c.error);
      const args = ['remember', c.text, '--json'];
      if (body.scope === 'global') args.push('--global');
      else if (body.scope === 'project' && SLUG.test(body.project ?? '')) args.push('--project', body.project);
      else if (body.scope === 'task' && SLUG.test(body.task ?? '')) args.push('--task', body.task);
      else return fail(res, 400, 'scope must be task (with task), project (with project) or global');
      if (body.pin === true) args.push('--pin');
      if (body.kind === 'rule') {
        if (body.scope === 'task') return fail(res, 400, 'a house rule applies to a whole project or everywhere');
        args.push('--kind', 'rule');
      }
      try {
        const out = await serial(() => runFocusCmd(args, 10000));
        return json(res, 200, { ok: true, memory: JSON.parse(out.stdout) });
      } catch (err) { return fail(res, 502, err.message); }
    }
    const nm = /^\/api\/needs-you\/(snooze|dismiss|restore)$/.exec(pathname);
    if (nm) {
      if (!need('POST')) return;
      return json(res, 200, attentionAction(nm[1], await readJson(req)));
    }
    if (pathname === '/api/since') {
      if (!need('GET')) return;
      const ts = new URL(req.url, 'http://localhost').searchParams.get('ts') ?? '';
      if (Number.isNaN(Date.parse(ts))) return fail(res, 400, 'ts must be an ISO timestamp');
      return json(res, 200, buildSince({ tasks: store.tasks(), messages: store.messages(config.device), since: new Date(ts).toISOString() }));
    }
    if (pathname === '/api/activity') {
      if (!need('GET')) return;
      const since = new URL(req.url, 'http://localhost').searchParams.get('since') ?? '7d';
      const days = { '1d': 1, '7d': 7, '30d': 30 }[since];
      if (!days) return fail(res, 400, 'since must be 1d, 7d or 30d');
      const sinceIso = new Date(now().getTime() - days * 86400000).toISOString();
      let bus;
      try { bus = readBus({ sinceIso }); } catch (err) { return fail(res, 502, `cannot read the message bus: ${err.message}`); }
      let projects = [];
      try { projects = readProjectsFull(); } catch { /* names fall back to slugs */ }
      return json(res, 200, { since, ...buildActivity({ ...bus, tasks: store.tasks().map(view), projects, now: now() }) });
    }
    if (pathname === '/api/settings') {
      if (req.method === 'GET') {
        const out = { terminal_app: config.terminalApp };
        for (const k of Object.keys(SETTINGS)) if (k !== 'terminal_app') out[k] = config.tunables[k] ?? null;
        if (out.quiet_hours === null && config.tunables.quiet_hours === undefined) out.quiet_hours = '22:00-08:00';
        if (out.notifications === null) out.notifications = true;
        if (out.stall_minutes === null) out.stall_minutes = 15;
        return json(res, 200, { settings: out, needs_restart: ['terminal_app'] });
      }
      if (!need('POST')) return;
      let changes;
      try { changes = validateSettings(await readJson(req)); } catch (err) { return fail(res, err instanceof EditError ? 400 : 500, err.message); }
      try { saveSettings(config.home, changes); } catch (err) { return fail(res, 500, `could not save settings: ${err.message}`); }
      for (const [k, v] of Object.entries(changes)) { if (k === 'terminal_app') config.terminalApp = v; else config.tunables[k] = v; }
      return json(res, 200, { ok: true, saved: Object.keys(changes) });
    }
    const em = /^\/api\/(tasks|projects)\/([^/]+)\/(edit|brief|note)$/.exec(pathname);
    if (em) {
      let slug;
      try { slug = decodeURIComponent(em[2]); } catch { return fail(res, 400, 'bad slug'); }
      if (!SLUG.test(slug)) return fail(res, 400, 'bad slug');
      const isTask = em[1] === 'tasks';
      let current = null;
      if (isTask) current = store.getTask(slug);
      else { try { current = readProjectsFull().find(p => p.slug === slug) ?? null; } catch (err) { return fail(res, 502, err.message); } }
      if (!current) return fail(res, 404, isTask ? 'no such task' : 'no such project');
      if (em[3] === 'brief' && req.method === 'GET') return json(res, 200, { brief: readText(path.join(config.focusRoot, em[1], slug, 'brief.md')) });
      if (!need('POST')) return;
      const body = await readJson(req);
      try {
        if (em[3] === 'brief') { writeBrief(config.focusRoot, em[1], slug, body.text); record('brief.edited', `${isTask ? 'task' : 'project'}:${slug}`, { slug, chars: String(body.text).length }); return json(res, 200, { ok: true }); }
        if (em[3] === 'note') {
          if (!isTask) return fail(res, 404, 'notes are per task');
          const file = writeNote(config.focusRoot, slug, body.text, now());
          record('note.added', `task:${slug}`, { slug, file });
          return json(res, 200, { ok: true, file });
        }
        const args = isTask ? taskEditArgs(slug, body, current) : projectEditArgs(slug, body, current);
        if (!args.length) return json(res, 200, { ok: true, changed: false });
        await serial(() => runFocusCmd(args, 15000));
        record(isTask ? 'task.edited' : 'project.edited', `${isTask ? 'task' : 'project'}:${slug}`, { slug, fields: Object.keys(body) });
        refresh();
        return json(res, 200, { ok: true, changed: true });
      } catch (err) {
        if (err instanceof EditError) return fail(res, 400, err.message);
        return fail(res, 502, err.message);
      }
    }
    const tm = /^\/api\/tasks\/([^/]+)\/(thread|message|read|action|run|proof|request-changes|reply)$/.exec(pathname);
    if (tm) {
      let slug;
      try { slug = decodeURIComponent(tm[1]); } catch { return fail(res, 400, 'bad slug'); }
      if (!SLUG.test(slug)) return fail(res, 400, 'bad slug');
      if (!store.getTask(slug)) return fail(res, 404, 'no such task');
      if (tm[2] === 'thread') {
        if (!need('GET')) return;
        return json(res, 200, threadResponse(slug));
      }
      if (tm[2] === 'run') {
        if (!need('GET')) return;
        return json(res, 200, runInfo(slug) ?? { status: null, running: false });
      }
      if (tm[2] === 'proof') {
        if (!need('GET')) return;
        return json(res, 200, await proofOfWork(slug));
      }
      if (!need('POST')) return;
      const body = await readJson(req);
      if (tm[2] === 'request-changes') return json(res, 200, await serial(() => requestChanges(slug, body)));
      if (tm[2] === 'reply') return json(res, 200, await serial(() => reply(slug, body)));
      if (tm[2] === 'message') return json(res, 200, await serial(() => sendMessage(slug, body)));
      if (tm[2] === 'action') return json(res, 200, await serial(() => taskAction(slug, body)));
      return json(res, 200, await markRead(slug));
    }
    if (pathname === '/api/tasks') {
      if (!need('GET')) return;
      return json(res, 200, { tasks: store.tasks().map(view), generated_at: now().toISOString() });
    }
    if (pathname.startsWith('/api/tasks/')) {
      if (!need('GET')) return;
      let slug;
      try { slug = decodeURIComponent(pathname.slice('/api/tasks/'.length)); } catch { return fail(res, 400, 'bad slug'); }
      if (!SLUG.test(slug)) return fail(res, 400, 'bad slug');
      const d = detail(slug);
      return d ? json(res, 200, d) : fail(res, 404, 'no such task');
    }
    if (pathname === '/api/health') {
      if (!need('GET')) return;
      return json(res, 200, health());
    }
    if (pathname === '/api/refresh') {
      if (!need('POST')) return;
      const r = refresh();
      return json(res, 200, { skipped: !!r.skipped, error: r.error ?? null, events: r.events.length });
    }
    if (pathname === '/api/projects') {
      if (!need('GET')) return;
      try { return json(res, 200, { projects: readProjects(), default_work_dir: DEFAULT_PROJECT_DIR }); } catch (err) { return fail(res, 502, `cannot read focusflow projects: ${err.message}`); }
    }
    if (pathname === '/api/history') {
      if (!need('GET')) return;
      const slug = new URL(req.url, 'http://localhost').searchParams.get('slug');
      if (!slug || !SLUG.test(slug)) return fail(res, 400, 'bad slug');
      if (!store.getTask(slug)) return fail(res, 404, 'no such task');
      try {
        const r = await runFocusCmd(['transcript', slug, '--json'], 30000);
        return json(res, 200, JSON.parse(r.stdout));
      } catch (err) { return fail(res, 502, err.message); }
    }
    if (pathname === '/api/open') {
      if (!need('POST')) return;
      const body = await readJson(req);
      const r = await serial(() => openTask(body.slug, body.harness));
      return r.ok ? json(res, 200, { ok: true, action: r.action, output: r.output }) : fail(res, 502, r.error);
    }

    if (pathname === '/api/projects/overview') {
      if (!need('GET')) return;
      try { return json(res, 200, buildOverviewNow()); } catch (err) { return fail(res, 502, `cannot read focusflow projects: ${err.message}`); }
    }
    if (pathname === '/api/archive') {
      if (!need('GET')) return;
      try { return json(res, 200, buildArchive({ tasks: store.tasks().map(view), projects: readProjectsFull() })); } catch (err) { return fail(res, 502, `cannot read focusflow projects: ${err.message}`); }
    }
    const pm = /^\/api\/projects\/([^/]+)\/(action|message|task)$/.exec(pathname);
    if (pm) {
      if (!need('POST')) return;
      let pslug;
      try { pslug = decodeURIComponent(pm[1]); } catch { return fail(res, 400, 'bad slug'); }
      const body = await readJson(req);
      if (pm[2] === 'action') return json(res, 200, await serial(() => projectAction(pslug, body)));
      if (pm[2] === 'message') return json(res, 200, await serial(() => projectMessage(pslug, body)));
      return json(res, 200, await serial(() => draftSubtask(pslug, body)));
    }
    if (pathname === '/api/pick-folder') {
      if (!need('POST')) return;
      return json(res, 200, await pickFolderNow(await readJson(req)));
    }
    if (pathname === '/api/projects/new') {
      if (!need('POST')) return;
      return json(res, 200, await serial(async () => newProject(await readJson(req))));
    }
    if (pathname === '/api/stats') {
      if (!need('GET')) return;
      return json(res, 200, await statsNow(new URL(req.url, 'http://localhost').searchParams.get('since') ?? 'all'));
    }
    if (pathname === '/api/search') {
      if (!need('GET')) return;
      return json(res, 200, await searchNow(new URL(req.url, 'http://localhost').searchParams.get('q')));
    }
    if (pathname === '/api/doctor') {
      if (!need('GET')) return;
      return json(res, 200, await doctorNow());
    }
    if (pathname === '/api/capture') {
      if (!need('POST')) return;
      const body = await readJson(req);
      return json(res, 200, await serial(() => captureTask(body)));
    }
    return fail(res, 404, 'not found');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch(err => {
      if (err instanceof HttpError && !res.headersSent) return json(res, err.status, { error: err.message, ...err.data });
      console.error(err);
      if (!res.headersSent) fail(res, 500, 'internal error');
      else res.end();
    });
  });
  return { server, refresh, status, serial, pollInbox: poller.pollOnce };
}
