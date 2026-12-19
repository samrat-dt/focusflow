import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
function preview(bundle, additions = {}) {
  const events = {},
    nodes = {},
    store = new Map();
  const querySelector = (s) =>
    (nodes[s] ??= {
      innerHTML: '',
      scrollTop: 0,
      classList: { add() {} },
      focus() {},
      querySelector() {
        return null;
      },
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
    });
  const listen = (k, fn) => {
    const prev = events[k];
    events[k] = (...args) => {
      prev?.(...args);
      fn(...args);
    };
  };
  const context = vm.createContext({
    ...additions,
    location: { hash: '', search: '' },
    document: { querySelector, addEventListener: listen },
    addEventListener: listen,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) },
    setTimeout() {},
    clearTimeout() {},
    setInterval(fn) {
      events.tick = fn;
    },
    clearInterval() {},
    FormData: class {
      constructor(f) {
        this.get = (k) => f[k];
      }
    },
  });
  const run = (s) => vm.runInContext(s, context);
  run("Object.defineProperty(globalThis, 'top', {get: () => globalThis, configurable: false})");
  if (bundle) run(bundle);
  else {
    run(read('icons.js'));
    run(read('studio.js'));
  }
  const visit = (r) => {
    context.location.hash = '#' + r;
    events.hashchange();
    return nodes['#shell'].innerHTML;
  };
  return { run, visit, nodes, events };
}
test('Workspace, four primary views, archive and every project render', () => {
  const { visit, run } = preview();
  for (const r of [
    'workspace',
    'tasks',
    'folder',
    'inbox',
    'archive',
    'project/0',
    'project/1',
    'project/2',
    'task/0',
  ]) {
    const html = visit(r);
    assert.doesNotMatch(html, /undefined|Ready for review|Approve|NaN/);
    assert.match(html, /<main/);
  }
  assert.doesNotMatch(visit('workspace'), /Redesign the command bar/);
  assert.doesNotMatch(visit('tasks'), /Board|In progress|Backlog|Up next|Paused/);
  assert.match(visit('tasks'), /Search tasks and chats/);
  assert.match(run("filter='keyboard selection';groups(data.tasks)"), /Redesign the command bar/);
});
test('Complete, undo, pin, focus, switch, draft and simulated stream', () => {
  const { run, visit, nodes, events } = preview();
  run("action('done:0')");
  assert.equal(run('get(0).status'), 'done');
  run("action('undo');action('pin:1')");
  assert.equal(run('get(0).status'), 'progress');
  assert.equal(run('data.pin'), 1);
  visit('task/0');
  run("action('focus')");
  assert.doesNotMatch(nodes['#shell'].innerHTML, /<nav/);
  run("action('focus'); action('inspect')");
  assert.match(nodes['#shell'].innerHTML, /Task details/);
  events.input({ target: { id: 'draft', value: '<img onerror=bad>', dataset: {} } });
  run("action('switch:2')");
  assert.match(nodes['#shell'].innerHTML, /&lt;img/);
  events.submit({ preventDefault() {}, target: { id: 'chat' } });
  assert.match(nodes['#shell'].innerHTML, /Stop reply/);
  for (let i = 0; i < 50 && run('streams.size'); i++) events.tick();
  assert.equal(run('get(0).chat.at(-1)[0]'), 'Grok');
  assert.match(nodes['#shell'].innerHTML, /Continued with Grok/);
  assert.doesNotMatch(nodes['#shell'].innerHTML, /<img/);
});
test('New task, search, inspector and keyboard navigation', () => {
  const { run, visit, events, nodes } = preview();
  run("action('new')");
  events.input({ target: { id: 'request', value: 'Try Swiss', dataset: {} } });
  run("action('saveLater')");
  assert.equal(run('streams.size'), 0);
  assert.match(visit('task/9'), /Saved for later/);
  run("action('startSaved:interactive')");
  assert.equal(run('active().chat[0][1]'), 'Try Swiss');
  run("action('done:9')");
  assert.match(visit('archive'), /Try Swiss/);
  run("action('search')");
  assert.match(nodes.dialog.innerHTML, /Try Swiss/);
  run("action('close')");
  events.keydown({
    key: 'n',
    target: { matches: () => false, closest: () => null },
    preventDefault() {},
  });
  events.hashchange();
  assert.match(nodes['#shell'].innerHTML, /New task/);
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

test('offline HTML boots with browser window.top and valid CSP hashes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ff-preview-'));
  try {
    const path = join(dir, 'preview.html');
    execFileSync(process.execPath, [fileURLToPath(new URL('build.mjs', import.meta.url)), path]);
    const html = readFileSync(path, 'utf8');
    assert.doesNotMatch(html, /data:image\/webp|optic\.webp|pointermove/);
    assert.ok(
      html.includes('data:image/svg+xml;base64,' + Buffer.from(read('favicon.svg')).toString('base64')),
    );
    const logoPath = read('focusflow.svg').match(/ d="([^"]+)"/)[1];
    assert.ok(html.includes(logoPath) && read('favicon.svg').includes(logoPath));
    assert.match(html, /<h1>New task<\/h1>/);
    for (const tag of ['style', 'script']) {
      const body = html.split('<' + tag + '>')[1].split('</' + tag + '>')[0];
      assert.ok(html.includes('sha256-' + createHash('sha256').update(body).digest('base64')));
      if (tag === 'script') {
        const { nodes, visit, run } = preview(body);
        assert.ok(nodes['#shell'].innerHTML.includes('id="request"'));
        assert.ok(visit('task/0').includes('Message Codex'));
        assert.ok(run('top === globalThis'));
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the request becomes a separate interactive task with its full brief and no project by default', () => {
  const { events, run, nodes } = preview();
  events.input({
    target: { id: 'request', value: 'Check the landing page\nKeep all headings', dataset: {} },
  });
  events.change({ target: { id: 'launchAgent', value: '2' } });
  events.submit({ target: { id: 'launch' }, preventDefault() {} });
  events.hashchange();
  assert.equal(run('active().title'), 'Check the landing page');
  assert.equal(run('active().project'), -1);
  assert.equal(run('active().chat[0][1]'), 'Check the landing page\nKeep all headings');
  assert.equal(run('active().agent'), 2);
  assert.match(nodes['#shell'].innerHTML, /Grok/);
  run("action('file:9:0')");
  assert.equal(run('project(active())'), 'Forma');
  run("action('file:9:-1')");
  assert.equal(run('active().project'), -1);
});

test('background launch leaves the composer free and preserves the next draft as results arrive', () => {
  const { events, run, nodes } = preview();
  events.input({ target: { id: 'request', value: 'Find broken links', dataset: {} } });
  events.change({ target: { id: 'launchProject', value: '1' } });
  events.keydown({
    key: 'Enter',
    metaKey: true,
    shiftKey: true,
    target: { id: 'request', matches: () => true },
    preventDefault() {},
  });
  assert.equal(run('route()'), 'workspace');
  assert.equal(run('get(9).project'), 1);
  assert.equal(run('streams.size'), 1);
  assert.equal(run('launchDraft().project'), -1);
  assert.doesNotMatch(nodes['#shell'].innerHTML, /Find broken links/);
  run("action('toggleRecent')");
  assert.match(nodes['#recent'].innerHTML, /Find broken links/);
  events.input({ target: { id: 'request', value: 'My next task', dataset: {} } });
  for (let i = 0; i < 60 && run('streams.size'); i++) events.tick();
  assert.equal(run('get(9).unread'), true);
  assert.equal(run('launchDraft().text'), 'My next task');
  assert.equal(run('streams.size'), 0);
  run("action('bookmark');action('reuse:9')");
  assert.equal(run('launchDraft().text'), 'Find broken links');
  run("action('restoreDraft')");
  assert.equal(run('launchDraft().text'), 'My next task');
  nodes['#recent'].innerHTML = run("scope='free';groups(data.tasks)");
  assert.match(nodes['#recent'].innerHTML, /Refine the type scale/);
  assert.doesNotMatch(nodes['#recent'].innerHTML, /Find broken links/);
});

test('wordmark returns to composer without clearing a draft', () => {
  const { run, visit, events, nodes } = preview();
  events.input({ target: { id: 'request', value: 'Keep this draft', dataset: {} } });
  visit('task/0');
  run("action('homeComposer')");
  events.hashchange();
  assert.ok(nodes['#shell'].innerHTML.includes('Keep this draft'));
  assert.equal(run('route()'), 'workspace');
});

test('Recent chats only opens on request, preserves drafts, and links to complete history', () => {
  const { events, run, nodes, visit } = preview();
  assert.match(visit('workspace'), /aria-expanded="false"/);
  events.input({ target: { id: 'request', value: 'Finish my draft', dataset: {} } });
  run("action('toggleRecent')");
  assert.match(nodes['#recent'].innerHTML, /aria-expanded="true"/);
  assert.match(nodes['#recent'].innerHTML, /Redesign the command bar/);
  assert.match(nodes['#recent'].innerHTML, /data-act="go:tasks".*View all/);
  run("action('toggleRecent')");
  assert.doesNotMatch(nodes['#recent'].innerHTML, /View all|Redesign the command bar/);
  run("action('toggleRecent');action('go:tasks')");
  events.hashchange();
  assert.match(nodes['#shell'].innerHTML, /Export logo variants/);
  assert.match(nodes['#shell'].innerHTML, /Search tasks and chats/);
  assert.match(visit('workspace'), /aria-expanded="false"/);
  assert.equal(run('launchDraft().text'), 'Finish my draft');
});

test('connected workspace renders real tasks, merges history and dispatches one background request', async () => {
  const pending = [];
  const tasks = [
    {
      slug: 'old',
      name: 'Real task',
      status: 'review',
      kind: 'regular',
      harness: 'codex',
      project: 'demo',
    },
  ];
  const responses = {
    tasks: { tasks },
    projects: { projects: [{ slug: 'demo', name: 'Demo' }] },
    studio: { jobs: [] },
    'tasks/old': { brief: 'Original' },
    'history?slug=old': { turns: [{ role: 'user', text: 'First', agent: 'codex', at: '2025-01-01' }] },
    'studio?slug=old': { turns: [{ role: 'assistant', text: 'Answer', agent: 'grok', at: Date.now() }] },
  };
  const bundle =
    `globalThis.fetch=async (path,options)=>{
 const key=path.slice(5);
 if(options.body)pending.push([key,JSON.parse(options.body)]);
 if(key==='capture'){responses.tasks.tasks.push({slug:'new',name:'Build',status:'backlog'});return {ok:true,json:async()=>({slug:'new'})}}
 return {ok:true,json:async()=>responses[key]};
 };\n` +
    read('icons.js') +
    '\n' +
    read('live.js') +
    '\n' +
    read('studio.js');
  const { run, visit, nodes } = preview(bundle, { pending, responses });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(nodes['#shell'].innerHTML, /New task/);
  assert.doesNotMatch(nodes['#shell'].innerHTML, /Real task|Simulated/);
  assert.match(visit('tasks'), /Real task/);
  visit('task/0');
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(nodes['#shell'].innerHTML, /First.*Continued with Grok.*Answer/s);
  visit('workspace');
  await run("studioApi.launch('Build',true,false)");
  assert.equal(pending.length, 2);
  assert.equal(pending[1][1].slug, 'new');
  assert.equal(pending[1][1].background, true);
});

test('floating composer stays compact, accepts Return and hands the new task to the main window', async () => {
  const messages = [],
    calls = [];
  const bundle =
    `location.search='?quick';document.documentElement=document.querySelector('html');
 document.querySelector('#request').value='';
 globalThis.webkit={messageHandlers:{focusflow:{postMessage:m=>messages.push(m)}}};
 const tasks=[];
 globalThis.fetch=async (path,options)=>{
 const key=path.slice(5);
 if(options.body)calls.push(JSON.parse(options.body));
 if(key==='capture') tasks.push({slug:'new',name:'Build',status:'backlog'});
 return {ok:true,json:async()=>({tasks,projects:[],jobs:[],slug:'new'})}
 };\n` + [read('icons.js'), read('live.js'), read('studio.js')].join('\n');
  const { nodes, events, run } = preview(bundle, { messages, calls });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(nodes['#shell'].innerHTML, /Ask anything/);
  assert.doesNotMatch(nodes['#shell'].innerHTML, /Recent chats|New task|<nav|<header/);
  run("launchDraft().text='Build'");
  const enter = { key: 'Enter', target: { id: 'request' }, preventDefault() {} };
  events.keydown({ ...enter, shiftKey: true });
  assert.equal(calls.length, 0);
  events.keydown(enter);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls[1].background, false);
  assert.equal(messages.at(-1).task, 'new');
  events.keydown({ ...enter, key: 'Escape' });
  assert.equal(messages.at(-1), 'close');
});
