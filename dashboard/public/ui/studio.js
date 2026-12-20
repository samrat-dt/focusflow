'use strict';
const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const glyph = (k) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + P[k] + '</svg>';
const button = (action, body, css = '', label = '') =>
  '<button type="button" data-act="' +
  esc(action) +
  '" class="' +
  css +
  '"' +
  (label ? ' title="' + esc(label) + '" aria-label="' + esc(label) + '"' : '') +
  '>' +
  body +
  '</button>';
const icon = (a, k, l, css = '') => button(a, glyph(k), 'icon ' + css, l);
const option = (v, label, current) =>
  '<option value="' + esc(v) + '" ' + (v === current ? 'selected' : '') + '>' + esc(label) + '</option>';
const agents = ['Claude Code', 'Codex', 'Grok'];
const links = [
  ['workspace', 'Workspace'],
  ['inbox', 'Inbox'],
  ['tasks', 'Tasks'],
  ['folder', 'Projects'],
];
const key = studioApi.quick ? 'focusflow.quick.v1' : 'focusflow.studio.v1';
let data;
try {
  data = JSON.parse(localStorage.getItem(key));
} catch {}
data = { ...data, tasks: [], projects: [] };
const mobile = matchMedia('(max-width:820px)');
let drawer = false,
  focus = false,
  inspect = false,
  filter = '',
  timer,
  undo;
const dialog = $('dialog'),
  shell = $('#shell');
const streams = new Map();
const save = () => {
  try {
    localStorage.setItem(key, JSON.stringify(studioApi.preferences()));
  } catch {
    document.title = 'Focusflow — Session only';
  }
};
const get = (id) => data.tasks.find((t) => t.id === Number(id));
const route = () => studioApi.route();
const active = () => (route().startsWith('task/') ? get(route().split('/')[1]) : null);
const project = (t) => data.projects[t.project] || 'No project';
const ago = (t) => {
  const m = Math.max(0, Math.floor((Date.now() - t.at) / 60000));
  return m < 1
    ? 'now'
    : m < 60
      ? m + 'm ago'
      : m < 1440
        ? Math.floor(m / 60) + 'h ago'
        : Math.floor(m / 1440) + 'd ago';
};
const openTasks = () =>
  data.tasks.filter((t) => !t.archived && t.status !== 'done').sort((a, b) => b.at - a.at);

function note(text, revert) {
  clearTimeout(timer);
  undo = revert;
  $('#toast').innerHTML = esc(text) + (revert ? button('undo', 'Undo') : '');
  $('#toast').hidden = false;
  timer = setTimeout(() => ($('#toast').hidden = true), 5000);
}
let quickAccessOpen = false;
try {
  quickAccessOpen = localStorage.getItem('focusflow.quickAccessOpen') === 'true';
} catch {}
function nav() {
  const r = route(),
    n = inboxCount();
  const item = (id, label, k, count = '') =>
    button(
      'go:' + id,
      glyph(k) + '<span class="cut grow">' + esc(label) + '</span>' + count,
      (id === r || (id === 'tasks' && active()) ? 'active ' : '') +
        (id.startsWith('project/') ? 'project' : ''),
    );
  return (
    '<div class="scrim" data-act="collapse"></div><nav aria-label="Main">' +
    button(
      'homeComposer',
      '<svg class="mark" aria-hidden="true" viewBox="0 0 32 32"><path d="M6 5H18L16.8 10H10L9.1 14H15L13.8 19H8L6 27H1ZM20 5H32L30.8 10H24L23.1 14H29L27.8 19H22L20 27H15Z"/></svg>Focusflow',
      'brand flex',
      'Focusflow · Return to composer',
    ) +
    button('search', glyph('search') + '<span class="grow">Search</span><kbd>⌘ K</kbd>', 'search') +
    links
      .map(([id, label]) =>
        item(
          id,
          label,
          id,
          id === 'inbox' ? '<span data-inbox-count class="num red">' + (n || '') + '</span>' : '',
        ),
      )
      .join('') +
    `<button type="button" id="quick-toggle" class="eyebrow" data-act="toggleQuickAccess" aria-expanded="${quickAccessOpen}" aria-controls="quick-projects">${glyph('chevronRight')}Quick access</button><div id="quick-projects" ${quickAccessOpen ? '' : 'hidden'}>` +
    data.projects.map((p, i) => item('project/' + i, p, 'project')).join('') +
    '</div><div class="footer">' +
    button('settings', glyph('settings') + 'Settings') +
    '</div></nav>'
  );
}
function renderTopBar(t) {
  const r = route(),
    label =
      links.find(([id]) => id === r)?.[1] ||
      (r === 'archive' ? 'Archive' : data.projects[Number(r.split('/')[1])]);
  return (
    '<header class="bar">' +
    (!focus ? icon('collapse', 'panel', 'Toggle sidebar') : '') +
    '<div class="crumb">' +
    (t ? button('back', glyph('arrowLeft') + 'Back') + glyph('chevronRight') : '') +
    '<span class="cut">' +
    esc(t ? project(t) : label) +
    '</span></div><div class="grow"></div>' +
    (t
      ? '<div class="controls">' +
        (t.job || t.live || t.hasSession
          ? icon(
              (streams.has(t.id) ? 'handoff:' : 'terminal:') + t.id,
              'terminal',
              streams.has(t.id)
                ? 'Take over in terminal'
                : t.live
                  ? 'Focus terminal'
                  : 'Resume in terminal',
            )
          : '') +
        button('agent', esc(agents[t.agent]) + glyph('chevronDown'), 'quiet', 'Switch agent') +
        (!focus
          ? button('done:' + t.id, t.status === 'done' ? 'Reopen' : 'Mark done', 'small hide-focus') +
            icon('inspect', 'panel', 'Task details', 'hide-focus')
          : '') +
        icon('focus', 'focus', focus ? 'Exit focus mode (F)' : 'Focus mode (F)', focus ? 'red' : '') +
        '</div>'
      : r === 'workspace'
        ? ''
        : button(
            r === 'folder' ? 'newProject' : 'new',
            glyph('plus') + (r === 'folder' ? 'New project' : 'New task'),
            'primary',
          )) +
    '</header>'
  );
}
function row(t) {
  const live = streams.has(t.id);
  const pinned = t.id === data.pin;
  const desc = live
    ? 'Running'
    : t.unread
      ? 'New reply'
      : t.status === 'done'
        ? 'Done'
        : t.status === 'saved'
          ? 'Saved'
          : ago(t);
  const symbol = live
    ? 'bolt'
    : pinned
      ? 'pin'
      : t.status === 'done'
        ? 'check'
        : t.status === 'saved'
          ? 'clock'
          : null;
  return `<div class="launch-row" data-id="${t.id}">
 ${button('go:task/' + t.id, '<span class="signal ' + (live ? 'live' : t.unread ? 'new' : '') + '">' + (symbol ? glyph(symbol) : '') + '</span><span class="cut grow">' + esc(t.title) + '</span>', 'title', t.title)}
 ${button('assign:' + t.id, esc(project(t)), 'file cut', 'Assign project for ' + t.title)}
 <small class="agent-col">${agents[t.agent]}</small><span class="when ${live ? 'red' : ''}">${desc}</span>
 ${icon('menu:' + t.id, 'more', 'Actions for ' + t.title)}
 </div>`;
}
function section(label, list, extra = '') {
  return !list.length
    ? ''
    : '<section class="block"><div class="spread"><h2>' +
        esc(label) +
        '<span class="num">' +
        String(list.length).padStart(2, '0') +
        '</span></h2>' +
        extra +
        '</div><div class="rows">' +
        list.map((t) => row(t)).join('') +
        '</div></section>';
}
let inboxTab = 'attention';
function inboxTabs() {
  const inbox = inboxSections(data);
  const tabs = [
    ['attention', 'Attention', 'Nothing needs you.'],
    ['review', 'Review', 'Nothing to review.'],
    ['completed', 'Completed', 'Nothing completed this week.'],
  ];
  const list = inbox[inboxTab];
  return (
    '<div class="tabs" role="tablist">' +
    tabs
      .map(
        ([id, label]) =>
          '<button type="button" role="tab" data-act="inboxTab:' +
          id +
          '" aria-selected="' +
          (id === inboxTab) +
          '">' +
          label +
          '<span class="num">' +
          inbox[id].length +
          '</span></button>',
      )
      .join('') +
    '</div><div role="tabpanel">' +
    (list.length
      ? '<div class="rows">' +
        list
          .map(({ task, text, more }) =>
            button(
              'go:task/' + task.id,
              '<span class="grow"><strong>' +
                esc(task.project >= 0 ? project(task) : task.title) +
                '</strong><br><small class="full">' +
                esc(text) +
                (more ? '\n+' + more + ' more in this project' : '') +
                '</small></span>' +
                glyph('chevronRight'),
              'inbox-row',
            ),
          )
          .join('') +
        '</div>'
      : empty(tabs.find(([id]) => id === inboxTab)[2])) +
    '</div>'
  );
}
const inboxCount = () => {
  const inbox = inboxSections(data);
  return inbox.attention.length + inbox.review.length;
};
const heading = (label, extra = '') =>
  '<div class="head"><h1>' + esc(label) + '</h1>' + extra + '</div>';
const empty = (text) => '<p class="empty">' + esc(text) + '</p>';
let scope = 'all';
function launchDraft() {
  return (data.launch ??= { text: '', agent: data.defaultAgent ?? 1, project: -1 });
}
function launchControls() {
  const d = launchDraft();
  return `<form id="launch">
   <textarea id="request" aria-label="New task request" rows="3" placeholder="What would you like to work on?" required>${esc(d.text)}</textarea>
   <div class="launch-tools">
    <label class="picker">${glyph('terminal')}<select aria-label="Agent" id="launchAgent">${agents.map((a, i) => option(i, a, d.agent)).join('')}</select>${glyph('chevronDown')}</label>
    <label class="picker">${glyph('folder')}<select aria-label="Project" id="launchProject">${projectOptions(d.project)}</select>${glyph('chevronDown')}</label>
    ${studioApi.tools()}
    <span class="grow"></span>
    <button type="submit"  class="background-action" value="background" title="Run in background (⌘ Shift Enter)" ${d.text.trim() ? '' : 'disabled'}>${glyph('bolt')} Background</button>
    <button type="submit" class="launch-submit" value="interactive" title="Start with me (⌘ Enter)" ${d.text.trim() ? '' : 'disabled'}>Start ${glyph('arrow')}</button>
   </div>
 </form>
 <div class="launch-below">${studioApi.extras()}${button('library', glyph('book') + 'Prompts', 'small muted')}<span class="grow"></span>${button('saveLater', glyph('clock') + 'Save for later', 'small muted')}</div>`;
}
let recentOpen = false;
function recentRows() {
  const chats = data.tasks
    .filter((t) => !t.archived)
    .sort(
      (a, b) =>
        Number(streams.has(b.id)) - Number(streams.has(a.id)) ||
        Number(b.id === data.pin) - Number(a.id === data.pin) ||
        b.at - a.at,
    )
    .slice(0, 6);
  return chats.length
    ? '<div class="rows">' + chats.map(row).join('') + '</div>'
    : empty('No recent conversations.');
}
function recent() {
  return `<div class="spread recent-head">
 <button id="recent-toggle" type="button" aria-expanded="${recentOpen}" aria-controls="recent-list" data-act="toggleRecent">${glyph('chevronRight')}Recent chats</button>
 ${recentOpen ? button('go:tasks', 'View all ' + glyph('arrow'), 'small muted') : ''}
 </div><div id="recent-list" ${recentOpen ? '' : 'hidden'}>${recentOpen ? recentRows() : ''}</div>`;
}
function home() {
  const date = new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  return `<div class="launch-home">
 <div class="launch-head"><h1>New task</h1><span class="eyebrow">${date}</span></div>
 ${launchControls()}<div id="recent">${recent()}</div></div>`;
}
function refreshFeed() {
  if (recentOpen && route() === 'workspace' && $('#recent-list'))
    $('#recent-list').innerHTML = recentRows();
  const count = $('[data-inbox-count]');
  if (count) count.textContent = inboxCount() || '';
}
function launch(forceBackground = false, saveLater = false) {
  const d = launchDraft(),
    text = d.text.trim();
  if (!text) {
    $('#request')?.focus();
    return;
  }
  return studioApi.launch(text, forceBackground, saveLater);
}
function loadPrompt(text, agent) {
  const draft = launchDraft();
  if (draft.text.trim() && draft.text !== text) {
    data.shelved = { text: draft.text, agent: draft.agent };
    note('Previous draft kept in Saved prompts');
  }
  draft.text = text;
  draft.agent = agent;
  save();
  go('workspace');
  $('#request')?.focus();
}
const projectOptions = (n) =>
  option(-1, 'No project', n) + data.projects.map((p, i) => option(i, p, n)).join('');
function groups(list) {
  const q = filter.trim().toLowerCase();
  const matches = list
    .filter((t) => {
      if (scope === 'running' && !streams.has(t.id)) return false;
      if (scope === 'saved' && t.status !== 'saved') return false;
      if (scope === 'free' && t.project !== -1) return false;
      if (scope === 'done' && t.status !== 'done') return false;
      return (
        !q ||
        studioApi.matches(t) ||
        [t.title, t.brief, t.notes, project(t), agents[t.agent], ...t.chat.map((m) => m[1])].some((x) =>
          x?.toLowerCase().includes(q),
        )
      );
    })
    .sort((a, b) => b.at - a.at);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const week = new Date(today);
  week.setDate(today.getDate() - 6);
  const labels = new Map();
  for (const t of matches) {
    const date = new Date(t.at);
    const group =
      date >= today
        ? 'Today'
        : date >= yesterday
          ? 'Yesterday'
          : date >= week
            ? 'Last seven days'
            : date.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
    if (!labels.has(group)) labels.set(group, []);
    labels.get(group).push(t);
  }
  return (
    [...labels].map(([title, items]) => section(title, items)).join('') ||
    empty(
      q
        ? 'No matching conversations.'
        : {
            running: 'No agents running.',
            free: 'No unassigned tasks.',
            saved: 'Nothing saved for later.',
            done: 'No completed tasks.',
          }[scope] || 'No tasks yet.',
    )
  );
}
function listFor(r) {
  return data.tasks.filter(
    (t) => !t.archived && (r === 'tasks' || t.project === Number(r.split('/')[1])),
  );
}
function page(r) {
  if (r === 'workspace') return home();
  if (r === 'archive')
    return (
      heading('Archive') +
      (section(
        'Archived',
        data.tasks.filter((t) => t.archived),
      ) || empty('No archived tasks.'))
    );
  if (r === 'inbox') return heading('Inbox') + inboxTabs();
  if (r === 'folder')
    return (
      heading('Projects') +
      '<div class="rows">' +
      data.projects
        .map((p, i) =>
          button(
            'go:project/' + i,
            glyph('project') +
              '<span class="grow cut">' +
              esc(p) +
              '</span><small>' +
              openTasks().filter((t) => t.project === i).length +
              ' open</small>' +
              glyph('chevronRight'),
            'inbox-row',
          ),
        )
        .join('') +
      '</div>'
    );
  return (
    heading(
      r === 'tasks' ? 'Tasks' : data.projects[Number(r.split('/')[1])],
      r === 'tasks'
        ? button('go:archive', 'Archive', 'quiet')
        : button('projectSettings:' + r.split('/')[1], 'Project settings', 'quiet'),
    ) +
    (r.startsWith('project/')
      ? '<p class="project-summary">' +
        listFor(r).filter((t) => t.status === 'done').length +
        ' of ' +
        listFor(r).length +
        ' completed · ' +
        listFor(r).filter((t) => streams.has(t.id)).length +
        ' running</p>'
      : '') +
    '<div class="tools"><input type="search" id="filter" placeholder="Search tasks and chats" aria-label="Search tasks and chats" value="' +
    esc(filter) +
    '"><select id="scope" aria-label="Show tasks">' +
    [
      ['all', 'All tasks'],
      ['running', 'Running'],
      ['free', 'No project'],
      ['saved', 'Saved'],
      ['done', 'Completed'],
    ]
      .map(([v, l]) => option(v, l, scope))
      .join('') +
    '</select></div><div id="results">' +
    groups(listFor(r)) +
    '</div>'
  );
}
function inspector(t) {
  return (
    '<aside class="side"><div class="spread"><h2>Task details</h2>' +
    icon('inspect', 'x', 'Close details') +
    '</div><label>Task name<input data-field="title" value="' +
    esc(t.title) +
    '"></label><label>Project<select data-field="project">' +
    projectOptions(t.project) +
    '</select></label>' +
    ['brief', 'notes']
      .map(
        (k) =>
          '<label>' +
          (k === 'brief' ? 'Brief' : 'Notes shared with the selected agent') +
          '<textarea data-field="' +
          k +
          '" rows="5">' +
          esc(t[k]) +
          '</textarea></label>',
      )
      .join('') +
    (t.status === 'done'
      ? ''
      : button(
          'pin:' + t.id,
          glyph('pin') + (data.pin === t.id ? 'Unpin from workspace' : 'Pin to workspace'),
          'quiet',
        )) +
    '</aside>'
  );
}
function thread(t) {
  const live = streams.get(t.id);
  let previous;
  const messages = t.chat
    .map(([who, body, id]) => {
      const split =
        previous !== undefined && previous !== id
          ? '<div class="handoff">Continued with ' + agents[id] + '</div>'
          : '';
      previous = id;
      return (
        split +
        '<article class="message ' +
        (who === 'You' ? 'you' : '') +
        '"><div class="by">' +
        esc(who) +
        '</div><p>' +
        esc(body) +
        '</p></article>'
      );
    })
    .join('');
  return (
    '<div class="work"><div class="thread"><div class="scroll"><div class="page">' +
    button('inspect', glyph('info') + 'Details', 'small muted') +
    '<h1>' +
    esc(t.title) +
    '</h1>' +
    studioApi.links(t) +
    (messages || empty(t.brief || 'Start a conversation.')) +
    (live
      ? '<article class="message"><div class="by">' +
        agents[live.agent] +
        '</div><p id="stream">' +
        esc(live.body) +
        '</p></article>'
      : '') +
    '</div></div>' +
    (t.archived
      ? ''
      : t.status === 'saved'
        ? '<div class="compose spread">Saved for later<div class="flex">' +
          button('startSaved:background', 'Background', 'quiet') +
          button('startSaved:interactive', 'Start', 'primary') +
          '</div></div>'
        : t.status === 'done'
          ? '<div class="compose spread">Completed' +
            button('done:' + t.id, 'Reopen task', 'quiet') +
            '</div>'
          : '<form class="compose" id="chat"><textarea aria-label="Message" id="draft" rows="2" placeholder="Message ' +
            agents[t.agent] +
            '…">' +
            esc(t.draft) +
            '</textarea><div class="foot"><span>' +
            agents[t.agent] +
            '</span>' +
            (live
              ? icon('stop', 'stop', 'Stop reply')
              : '<button class="send" aria-label="Send message">' + glyph('up') + '</button>') +
            '</div></form>') +
    '</div>' +
    (inspect ? inspector(t) : '') +
    '</div>'
  );
}
let last = '',
  previousPage = 'workspace';
const scrolls = new Map();
function draw(end = false) {
  if (studioApi.quick) return studioApi.compose();
  const t = active(),
    r = route(),
    changed = last !== r;
  if ($('.scroll')) scrolls.set(last, $('.scroll').scrollTop);
  if (changed) {
    if (t) studioApi.load(t);
    if (t && !last.startsWith('task/')) previousPage = last || 'workspace';
    focus = false;
    recentOpen = false;
    inspect = false;
    filter = '';
    scope = 'all';
    drawer = false;
  }
  if (t?.unread) {
    studioApi.read(t);
    t.unread = false;
    save();
  }
  shell.className = focus ? 'focused' : '';
  shell.innerHTML =
    (!focus && (mobile.matches ? drawer : !data.collapsed) ? nav() : '') +
    '<main class="' +
    (r === 'workspace' ? 'workspace ' : t ? 'conversation ' : 'collection ') +
    (changed ? 'enter' : '') +
    '">' +
    renderTopBar(t) +
    (t ? thread(t) : '<div class="scroll"><div class="page">' + page(r) + '</div></div>') +
    '</main>';
  const s = $('.scroll');
  s.scrollTop =
    t?.job?.state === 'done' && end
      ? 0
      : end
        ? s.scrollHeight
        : (scrolls.get(r) ?? (t ? s.scrollHeight : 0));
  last = r;
  if (changed && r === 'workspace' && !mobile.matches && !dialog.open)
    $('#request')?.focus({ preventScroll: true });
}
function go(r) {
  drawer = false;
  if (route() === r) draw();
  else location.hash = '#' + (r.startsWith('task/') ? 'task/' + get(r.split('/')[1]).slug : r);
}
function popup(title, body) {
  dialog.innerHTML =
    '<div class="spread"><h2 id="dialog-title">' +
    esc(title) +
    '</h2>' +
    icon('close', 'x', 'Close') +
    '</div>' +
    body;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('input,textarea,.choice')?.focus();
}
function results(q = '') {
  const items = [
    ...links.map(([id, name]) => ['go:' + id, name, id]),
    ['new', 'New task', 'plus'],
    ['newProject', 'New project', 'folder'],
    ['go:archive', 'Archive', 'archive'],
    ['settings', 'Settings', 'settings'],
    ...data.projects.map((p, i) => ['go:project/' + i, p, 'project']),
    ...data.tasks.map((t) => ['go:task/' + t.id, t.title, t.status === 'done' ? 'check' : 'message']),
  ];
  return (
    items
      .filter(([, name]) => name.toLowerCase().includes(q.toLowerCase()))
      .map(([a, label, k]) =>
        button(a, glyph(k) + '<span class="cut">' + esc(label) + '</span>', 'choice'),
      )
      .join('') || empty('No results.')
  );
}
function createProject() {
  popup(
    'New project',
    '<form id="createProject"><input class="wide" name="title" placeholder="Project name" aria-label="Project name" required maxlength="160"><div class="foot">' +
      button('close', 'Cancel', 'muted') +
      '<button class="primary">Create</button></div></form>',
  );
}
function action(spec) {
  const [a, id] = spec.split(':'),
    t = id !== undefined && a !== 'startSaved' ? get(id) : active();
  if (dialog.open) dialog.close();
  if (t?.archived && ['done', 'assign', 'file', 'inspect', 'agent', 'terminal', 'handoff'].includes(a))
    return note('Archived task · Read only');
  if (studioApi.action(a, id, t, spec)) return;
  switch (a) {
    case 'inboxTab':
      inboxTab = id;
      draw();
      $('[data-act="inboxTab:' + id + '"]')?.focus({ preventScroll: true });
      return;
    case 'toggleQuickAccess':
      quickAccessOpen = !quickAccessOpen;
      $('#quick-toggle').setAttribute('aria-expanded', String(quickAccessOpen));
      $('#quick-projects').hidden = !quickAccessOpen;
      try {
        localStorage.setItem('focusflow.quickAccessOpen', String(quickAccessOpen));
      } catch {}
      return;
    case 'toggleRecent':
      recentOpen = !recentOpen;
      $('#recent').innerHTML = recent();
      $('#recent-toggle').focus({ preventScroll: true });
      return;
    case 'homeComposer':
      go('workspace');
      if (route() === 'workspace') $('#request')?.focus();
      return;
    case 'go':
      go(id);
      return;
    case 'back':
      go(previousPage);
      return;
    case 'collapse':
      if (mobile.matches) drawer = !drawer;
      else data.collapsed = !data.collapsed;
      break;
    case 'new':
      if (route().startsWith('project/') && !launchDraft().text)
        launchDraft().project = Number(route().split('/')[1]);
      go('workspace');
      if (route() === 'workspace') $('#request')?.focus();
      return;
    case 'saveLater':
      launch(false, true);
      return;
    case 'assign':
      popup(
        'Move to project',
        [-1, ...data.projects.keys()]
          .map((i) =>
            button(
              'file:' + id + ':' + i,
              glyph('folder') +
                esc(data.projects[i] ?? 'No project') +
                (t.project === i ? glyph('check') : ''),
              'choice',
            ),
          )
          .join(''),
      );
      return;
    case 'reuse':
      loadPrompt(t.chat.find((m) => m[0] === 'You')?.[1] || t.brief || t.title, t.agent);
      return;
    case 'bookmark': {
      const d = launchDraft();
      if (!d.text.trim()) {
        note('Write a request first');
        $('#request')?.focus();
        return;
      }
      data.prompts ??= [];
      if (!data.prompts.some((x) => x.text === d.text))
        data.prompts.push({ text: d.text, agent: d.agent });
      save();
      note('Prompt saved');
      return;
    }
    case 'library': {
      const library = data.prompts ?? [];
      popup(
        'Saved prompts',
        (launchDraft().text.trim()
          ? button('bookmark', glyph('plus') + 'Save current request', 'choice')
          : '') +
          (data.shelved ? button('restoreDraft', glyph('undo') + 'Previous draft', 'choice') : '') +
          (library.length
            ? library
                .map(
                  (x, i) =>
                    '<div class="flex">' +
                    button('use:' + i, '<span class="cut">' + esc(x.text) + '</span>', 'choice grow') +
                    icon('forget:' + i, 'trash', 'Remove prompt') +
                    '</div>',
                )
                .join('')
            : '<p>Type a request, then save it here to reuse it.</p>'),
      );
      return;
    }
    case 'restoreDraft':
      loadPrompt(data.shelved.text, data.shelved.agent);
      return;
    case 'use':
      loadPrompt(data.prompts[id].text, data.prompts[id].agent);
      return;
    case 'forget':
      data.prompts.splice(Number(id), 1);
      save();
      action('library');
      return;
    case 'newProject':
      createProject();
      return;
    case 'focus':
      focus = !focus;
      inspect = false;
      break;
    case 'inspect':
      inspect = !inspect;
      break;
    case 'pin':
      data.pin = data.pin === t.id ? null : t.id;
      note(data.pin === null ? 'Unpinned' : 'Pinned to workspace');
      break;
    case 'menu':
      popup(
        t.title,
        (streams.has(t.id) ? button('halt:' + id, glyph('stop') + 'Stop run', 'choice') : '') +
          button('reuse:' + id, glyph('refresh') + 'Reuse request', 'choice') +
          button('assign:' + id, glyph('folder') + 'Move to project', 'choice') +
          (t.status === 'done'
            ? ''
            : button(
                'pin:' + id,
                glyph('pin') + (data.pin === t.id ? 'Unpin' : 'Pin to workspace'),
                'choice',
              )) +
          button(
            'done:' + id,
            glyph(t.status === 'done' ? 'undo' : 'check') +
              (t.status === 'done' ? 'Reopen' : 'Mark done'),
            'choice',
          ),
      );
      return;
    case 'agent':
      popup(
        'Continue with',
        agents
          .map((x, i) =>
            button(
              'switch:' + i,
              '<span class="grow">' + x + '</span>' + (i === t.agent ? glyph('check') : ''),
              'choice' + (t.agent === i ? ' active' : ''),
            ),
          )
          .join('') + '<p>Sending shares recent conversation context with the selected agent.</p>',
      );
      return;
    case 'switch':
      delete data.model;
      active().agent = Number(id);
      studioApi.check(Number(id), false).catch((e) => note(e.message));
      break;
    case 'undo':
      $('#toast').hidden = true;
      undo?.();
      return;
    case 'search':
      popup(
        'Jump to',
        '<input class="wide" id="search" type="search" aria-label="Search" placeholder="Tasks, projects, commands"><div class="results">' +
          results() +
          '</div>',
      );
      return;
    default:
      return;
  }
  save();
  draw();
}
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (el) action(el.dataset.act);
  if (e.target === dialog) {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close();
  }
});
document.addEventListener('input', (e) => {
  const x = e.target,
    t = active();
  if (x.id === 'request') {
    launchDraft().text = x.value;
    $('.launch-submit').disabled = $('.background-action').disabled = !x.value.trim();
    save();
    return;
  }
  if (x.id === 'search') $('.results').innerHTML = results(x.value);
  if (x.id === 'filter') {
    studioApi.search(x.value);
    filter = x.value;
    $('#results').innerHTML = groups(listFor(route()));
  }
  if (t && x.id === 'draft') {
    t.draft = x.value;
    save();
  }
  if (t && ['brief', 'notes'].includes(x.dataset.field)) {
    t[x.dataset.field] = x.value;
    save();
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'scope') {
    scope = e.target.value;
    $('#results').innerHTML = groups(listFor(route()));
    return;
  }
  if (e.target.id === 'launchAgent' || e.target.id === 'launchProject') {
    launchDraft()[e.target.id === 'launchAgent' ? 'agent' : 'project'] = Number(e.target.value);
    save();
    return;
  }
  const field = e.target.dataset.field,
    t = active();
  if (!t) return;

  if (field) return studioApi.edit(t, field, e.target.value);
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.id === 'launch') {
    launch(e.submitter?.value === 'background');
    return;
  }
  if (f.id === 'chat') {
    const t = active(),
      text = t.draft.trim();
    if (!text || streams.has(t.id)) return;
    return studioApi.send(t, text, false);
  }
  const d = new FormData(f),
    title = d.get('title').trim();
  if (!title) return;
  dialog.close();
  if (f.id === 'createProject') {
    return studioApi.project(title);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  const k = e.key.toLowerCase(),
    mod = e.metaKey || e.ctrlKey;
  if (dialog.open) {
    const choices = [...dialog.querySelectorAll('.choice')];
    if (choices.length && ['arrowdown', 'arrowup'].includes(k)) {
      e.preventDefault();
      const ix = choices.indexOf(e.target);
      choices[(ix + (k === 'arrowdown' ? 1 : -1) + choices.length) % choices.length].focus();
    }
    if (k === 'enter' && e.target.id === 'search') {
      e.preventDefault();
      choices[0]?.click();
    }
    return;
  }
  if (studioApi.quick) {
    if (k === 'enter' && e.target.id === 'request' && (!e.shiftKey || mod)) {
      e.preventDefault();
      if (!e.repeat) launch(mod && e.shiftKey);
    }
    return;
  }
  if (mod && k === 'j') {
    e.preventDefault();
    action('new');
    return;
  }
  if (mod && k === 'k') {
    e.preventDefault();
    action('search');
    return;
  }
  if (k === 'escape') {
    if (e.target.matches('input,textarea,select')) {
      e.target.blur();
      return;
    }
    if (inspect) action('inspect');
    else if (focus) action('focus');
    else if (drawer) action('collapse');
    else if (active()) action('back');
    return;
  }
  if (e.target.matches('input,textarea,select')) {
    if (e.target.id === 'request' && mod && k === 'enter') {
      e.preventDefault();
      if (!e.repeat) launch(e.shiftKey);
      return;
    }
    if (e.target.id === 'draft' && k === 'enter' && !e.shiftKey) {
      e.preventDefault();
      $('#chat').requestSubmit();
    }
    return;
  }
  if (mod && /^[1-4]$/.test(k)) {
    e.preventDefault();
    go(links[Number(k) - 1][0]);
    return;
  }
  if (mod || e.altKey) return;
  if (k === 'n') {
    e.preventDefault();
    action('new');
  }
  if (k === 'f' && active()) action('focus');
  const row = e.target.closest('[data-id]');
  if (k === ' ' && row && e.target.matches('.title')) {
    e.preventDefault();
    const t = get(row.dataset.id);
    popup(
      t.title,
      '<small>' +
        esc(project(t)) +
        ' · ' +
        agents[t.agent] +
        '</small><p>' +
        esc(t.brief || 'No brief yet.') +
        '</p><div class="foot">' +
        button('go:task/' + t.id, 'Open task', 'primary') +
        '</div>',
    );
  }
});
addEventListener('hashchange', () => draw());
mobile.addEventListener('change', () => {
  drawer = false;
  draw();
});
studioApi.boot();
