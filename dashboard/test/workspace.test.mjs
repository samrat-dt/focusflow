import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const read = (name) => readFileSync(new URL('../public/ui/' + name, import.meta.url), 'utf8');
function preview(bundle, additions = {}) {
  const events = {},
    nodes = {},
    store = new Map();
  const querySelector = (s) =>
    (nodes[s] ??= {
      innerHTML: '',
      scrollTop: 0,
      classList: { add() {}, toggle() {} },
      focus() {},
      setAttribute(k, v) { this[k] = v; },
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
    URLSearchParams,
    ...additions,
    location: { hash: '', search: '' },
    document: { documentElement: querySelector('html'), querySelector, addEventListener: listen },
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
    run(read('sections.js'));
    run(read('studio.js'));
  }
  const visit = (r) => {
    context.location.hash = '#' + r;
    events.hashchange();
    return nodes['#shell'].innerHTML;
  };
  return { run, visit, nodes, events };
}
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
    'needs-you': { items: [] },
    'tasks/old': { brief: 'Original' },
    'history?slug=old': { turns: [{ role: 'user', text: 'First', agent: 'codex', at: '2025-01-01' }] },
    'studio?slug=old': { turns: [{ role: 'assistant', text: 'Answer', agent: 'grok', at: Date.now() }] },
  };
  const bundle =
    `globalThis.fetch=async (path,options)=>{
 const key=path.slice(5);
 if(key.startsWith('agents'))return {ok:true,json:async()=>({agents:[{agent:'codex',state:'ready'}]})};
 if(options.body)pending.push([key,JSON.parse(options.body)]);
 if(key==='capture'){responses.tasks.tasks.push({slug:'new',name:'Build',status:'backlog'});return {ok:true,json:async()=>({slug:'new'})}}
 return {ok:true,json:async()=>responses[key]};
 };\n` +
    read('icons.js') +
    '\n' +
    read('sections.js') +
    '\n' +
    read('live.js') +
    '\n' +
    read('settings.js') +
    '\n' +
    read('studio.js');
  const { run, visit, nodes } = preview(bundle, { pending, responses });
  await new Promise((resolve) => setImmediate(resolve));
  assert.match(nodes['#shell'].innerHTML, /id="quick-projects" hidden/);
  run("action('toggleQuickAccess')");
  assert.equal(nodes['#quick-projects'].hidden, false);
  assert.equal(run("localStorage.getItem('focusflow.quickAccessOpen')"), 'true');
  assert.match(run('nav()'), /aria-expanded="true" aria-controls="quick-projects"/);
  run("action('toggleQuickAccess')");
  assert.equal(nodes['#quick-projects'].hidden, true);
  assert.equal(nodes['#quick-toggle']['aria-expanded'], 'false');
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
 if(key.startsWith('agents'))return {ok:true,json:async()=>({agents:[{agent:'codex',state:'ready'}]})};
 if(options.body)calls.push(JSON.parse(options.body));
 if(key==='capture') tasks.push({slug:'new',name:'Build',status:'backlog'});
 return {ok:true,json:async()=>({tasks,projects:[],jobs:[],items:[],slug:'new'})}
 };\n` + [read('icons.js'), read('sections.js'), read('live.js'), read('settings.js'), read('studio.js')].join('\n');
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

test('one interface handles all preferences and preserves a draft during sign-in', async () => {
  const calls = [];
  const bundle =
    `globalThis.fetch=async (url,opts)=>{
 const key=url.slice(5);calls.push(key);
 return {ok:true,json:async()=>({tasks:[],projects:[],jobs:[],items:[],settings:{terminal_app:'iTerm2'},agents:[{agent:'codex',state:'signed out'}],memories:[],status:'scheduler: not installed'})};
 };\n` + ['icons.js', 'live.js', 'settings.js', 'studio.js'].map(read).join('\n');
  const { nodes, run } = preview(bundle, { calls });
  const flush = () => new Promise((r) => setImmediate(r));
  await flush();
  run("dialog.close();launchDraft().text='Do something'");
  await run("studioApi.launch('Do something',true,false)");
  assert.equal(run('launchDraft().text'), 'Do something');
  assert.ok(!calls.includes('capture'));
  assert.match(nodes.dialog.innerHTML, /Sign in/);
  for (const [i, label] of [
    'Terminal',
    'Sign in',
    'Delegation',
    'Quiet hours',
    'Save memory',
    'Scheduler',
    'Back up',
    'diagnostics',
  ].entries()) {
    run('preferencesView.show(' + i + ')');
    await flush();
    assert.ok(nodes['#prefContent'].innerHTML.includes(label), label);
    assert.doesNotMatch(nodes.dialog.innerHTML, /classic|Advanced dashboard/);
  }
});
