'use strict';
const studioApi = (() => {
  const codes = ['claude', 'codex', 'grok'];
  const params = new URLSearchParams(location.hash.slice(1));
  const quick = location.search.includes('quick') || params.get('route') === '/quick';
  let token = params.get('token');
  try {
    if (token) localStorage.setItem('focusflow-token', token);
    else token = localStorage.getItem('focusflow-token');
  } catch {}
  if (params.has('token') || params.has('route') || params.has('task')) {
    const target = params.get('route') || (params.has('task') ? '/task/' + params.get('task') : '/home');
    history.replaceState(
      null,
      '',
      location.pathname + (quick ? '?quick' : '') + '#' + (quick ? 'workspace' : target),
    );
  }
  function recover(message) {
    if (dialog.open) dialog.close();
    shell.innerHTML =
      '<section class="recovery"><h1>FocusFlow</h1><p>' +
      esc(message) +
      '</p><p>Open the Mac app again, or paste the local dashboard key from ~/.focusflow/dashboard/token.</p><input id="accessKey" type="password" autocomplete="off" placeholder="Dashboard key" aria-label="Dashboard key"><button id="retryAccess" class="primary">Reconnect</button></section>';
    $('#retryAccess').onclick = () => {
      const newKey = $('#accessKey').value.trim();
      if (newKey)
        location.replace('/' + (quick ? '?quick' : '') + '#token=' + encodeURIComponent(newKey));
      location.reload();
    };
  }
  function menuRoute() {
    const name = location.hash.replace(/^#\/?/, '');
    if (!/^(memory|settings|about|help)(\/|$)/.test(name)) return;
    history.replaceState(null, '', '#workspace');
    preferencesView.show(name === 'memory' ? 4 : name === 'settings' ? 0 : 7);
  }
  async function check(index, fresh = true) {
    const list = (await api('agents' + (fresh ? '?fresh=1' : ''))).agents;
    const r = list.find((x) => x.agent === codes[index]);
    if (!r) throw Error('Agent check unavailable');
    if (r.state === 'unknown') note('Sign-in status unknown. The CLI may ask you to connect.');
    if (['ready', 'unknown'].includes(r.state)) return true;
    if (quick) globalThis.webkit?.messageHandlers.focusflow.postMessage({ height: 290 });
    popup(
      'Connect your agent',
      preferencesView.provider(r) +
        '<p>Your request is saved. Sign in, then retry or select another agent.</p>' +
        button('check:' + index, 'Check again', 'primary') +
        button('close', 'Switch agent', 'quiet'),
    );
    return false;
  }
  let pool = [];
  let projects = [],
    busy = false,
    stamp = '',
    polling = false;
  const report = (e) => note(e.message || String(e));
  async function api(path, body) {
    const r = await fetch('/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        'x-focusflow-token': token || '',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await r.json();
    if (r.status === 401) recover('The dashboard access key is missing or expired.');
    if (!r.ok) throw Error(result.error || 'Request failed');
    return result;
  }
  function preferences() {
    const { tasks, projects: _, ...prefs } = data;
    prefs.saved = tasks.map(({ slug, id, notes, draft, readAt, agent, request }) => ({
      slug,
      id,
      notes,
      draft,
      readAt,
      agent,
      request,
    }));
    prefs.projectSlug = projects[data.launch?.project]?.slug;
    return prefs;
  }
  function route() {
    const raw = location.hash.slice(1).replace(/^\//, '');

    if (raw.startsWith('task/')) {
      const t = data.tasks.find((x) => x.slug === raw.slice(5));
      if (t) return 'task/' + t.id;
    }
    return { home: 'workspace', projects: 'folder' }[raw] || raw || 'workspace';
  }
  function paint(end = false) {
    const el = document.activeElement;
    const id = el?.id,
      start = el?.selectionStart,
      finish = el?.selectionEnd;
    draw(end);
    if (['draft', 'request', 'filter'].includes(id)) {
      const field = document.getElementById(id);
      field?.focus({ preventScroll: true });
      if (field && start != null) field.setSelectionRange(start, finish);
    }
  }
  let needStamp = '';
  async function sync() {
    const [all, p, j, n] = await Promise.all([
      api('tasks'),
      api('projects'),
      api('studio'),
      api('needs-you'),
    ]);
    const asked = await Promise.all(
      n.items.filter((x) => x.kind === 'question').map((x) => api('tasks/' + x.slug + '/thread')
        .then((r) => [x.slug, r.messages.findLast((m) => m.direction === 'in')?.body])),
    );
    data.needs = n.items;
    data.messages = Object.fromEntries(asked);
    needStamp = JSON.stringify(n.items.map((x) => [x.key, x.fp]));
    const saved = data.tasks.length ? data.tasks : data.saved || [];
    const selected = projects[launchDraft().project]?.slug || data.projectSlug;
    projects = p.projects;
    data.projects = projects.map((x) => x.name);
    launchDraft().project = projects.findIndex((x) => x.slug === selected);
    delete data.projectSlug;
    let next = Math.max(-1, ...saved.map((t) => t.id)) + 1;
    streams.clear();
    data.tasks = all.tasks
      .filter((x) => !x.kind || x.kind === 'regular')
      .map((x) => {
        const old = saved.find((t) => t.slug === x.slug);
        const job = j.jobs.find((y) => y.slug === x.slug);
        const agent = old?.agent ?? Math.max(0, codes.indexOf(job?.agent || x.harness || 'codex'));
        const t = Object.assign(old || { id: next++ }, {
          slug: x.slug,
          title: x.name,
          archived: x.archived,
          live: x.live,
          hasSession: x.has_session,
          job,
          agent,
          at: Math.max(job?.at || 0, Date.parse(x.updated_at || x.created_at) || 0),
          status: x.status === 'done' ? 'done' : x.status === 'backlog' && !job ? 'saved' : 'progress',
          project: projects.findIndex((y) => y.slug === x.project),
          brief: old?.brief || old?.request || '',
          notes: old?.notes || '',
          draft: old?.draft || '',
          chat: old?.chat || [],
          unread: !!job && job.state !== 'running' && job.at !== old?.readAt,
        });
        if (job?.state === 'running') streams.set(t.id, { agent, body: job.info });
        return t;
      });
    pool = j.available || [];
    stamp = JSON.stringify(j.jobs);
    save();
  }
  async function load(t) {
    try {
      const [detail, past, local, thread] = await Promise.all([
        api('tasks/' + t.slug),
        api('history?slug=' + t.slug).catch((e) => ({ warnings: [e.message] })),
        api('studio?slug=' + t.slug),
        api('tasks/' + t.slug + '/thread').catch(() => null),
      ]);
      t.updates = detail.notes || [];
      t.files = local.files || [];
      t.assignments = local.assignments || [];
      t.brief = detail.brief || t.request || '';
      t.chat = [
        ...(past.turns || []).map((x) => ({ ...x, at: Date.parse(x.at) })),
        ...(past.includes_studio ? [] : local.turns),
        ...(thread?.messages || [])
          .filter((m) => ![...(past.turns || []), ...local.turns].some((x) => x.text === m.body))
          .map((m) => ({
            at: Date.parse(m.at),
            role: m.direction === 'out' ? 'user' : 'assistant',
            agent: thread.harness || codes[t.agent],
            text: m.body,
          })),
      ]
        .sort((a, b) => a.at - b.at)
        .map((x) => {
          const i = Math.max(0, codes.indexOf(x.agent));
          return [
            x.role === 'user' ? 'You' : x.role === 'check' ? 'Verification · ' + agents[i] : agents[i],
            x.text,
            i,
          ];
        });
      t.warning = (past.warnings || []).join(' ');
      if (active() === t) {
        paint(true);
        if (t.files.length && t.job?.state === 'blocked') $('.scroll').scrollTop = 0;
      }
    } catch (e) {
      report(e);
    }
  }
  async function guarded(fn) {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      busy = false;
    }
  }
  async function start(t, text, background, checked = false) {
    const selected = t.agent;
    if (!checked && !(await check(selected))) return;
    if (t.agent !== selected) return note('Agent changed. Send when ready.');
    await api('studio', {
      op: 'start',
      slug: t.slug,
      text,
      agent: codes[t.agent],
      background,
      model:
        data.modelAgent === t.agent && data.model
          ? data.model
          : data.models?.[codes[t.agent]] || undefined,
      excluded: data.excluded || [],
      budget: data.budget,
      team: !!data.team && background,
      memory: t.notes,
    });
    if (t.draft.trim() === text) t.draft = '';
    save();
    await sync();
    if (quick) {
      compose();
      globalThis.webkit?.messageHandlers.focusflow.postMessage(background ? 'close' : { task: t.slug });
      return;
    }
    if (!background) go('task/' + t.id);
    else {
      go('workspace');
      note('Running with ' + agents[t.agent]);
    }

    if (active() === t) await load(t);
  }
  function launch(text, bg, later) {
    return guarded(async () => {
      const d = { ...launchDraft() };
      if (!later && !(await check(d.agent))) return;
      if (
        launchDraft().text !== d.text ||
        launchDraft().agent !== d.agent ||
        launchDraft().project !== d.project
      )
        return note('Draft changed. Send when ready.');
      const name =
        text.split('\n')[0].replace(/\s+/g, ' ').replace(/^-+/, '').trim().slice(0, 90) || 'New task';
      const result = await api('capture', {
        name,
        project: projects[d.project]?.slug,
        note: text.slice(0, 2000),
      });
      await sync();
      const t = data.tasks.find((x) => x.slug === result.slug);
      if (!t) throw Error('Task saved. Reload to open it.');
      t.request = text;
      t.agent = d.agent;
      if (launchDraft().text === d.text) data.launch = { text: '', agent: t.agent, project: -1 };
      save();
      draw();
      if (text.length > 2000) await api('tasks/' + t.slug + '/brief', { text });
      if (later) {
        note('Saved for later');
        return;
      }
      try {
        await start(t, text, bg, true);
      } catch (e) {
        if (quick) globalThis.webkit?.messageHandlers.focusflow.postMessage({ task: t.slug });
        else go('task/' + t.id);
        throw e;
      }
    });
  }
  const send = (t, text, bg) => guarded(() => start(t, text, bg));
  async function change(t, op, project) {
    await api('studio', { slug: t.slug, op, project });
    await sync();
    paint();
    if (op === 'done' || op === 'reopen')
      note(op === 'done' ? 'Completed' : 'Reopened', () =>
        change(t, op === 'done' ? 'reopen' : 'done').catch(report),
      );
  }
  function project(name) {
    return guarded(async () => {
      const { path } = await api('pick-folder', { prompt: 'Choose a working folder for ' + name });
      if (!path) return;
      const { slug } = await api('projects/new', { name, work_dir: path });
      await sync();
      const index = projects.findIndex((x) => x.slug === slug);
      launchDraft().project = index;
      save();
      if (route() === 'workspace') draw();
      else go('project/' + index);
    });
  }
  function edit(t, field, value) {
    if (field === 'project')
      return change(t, 'move', projects[Number(value)]?.slug ?? null).catch(report);
    if (field === 'notes') return save();
    return guarded(async () => {
      const title = field === 'title';
      await api(
        'tasks/' + t.slug + (title ? '/edit' : '/brief'),
        title ? { name: value } : { text: value },
      );
      t[field] = value;
      paint();
    });
  }
  function action(a, id, t, spec) {
    switch (a) {
      case 'check':
        check(Number(id))
          .then((ok) => {
            if (ok) note('Ready. Send your saved request when you’re ready.');
          })
          .catch(report);
        break;
      case 'done':
        change(t, t.status === 'done' ? 'reopen' : 'done').catch(report);
        break;
      case 'file':
        edit(t, 'project', spec.split(':')[2]);
        break;
      case 'startSaved':
        send(t, t.request || t.brief || t.title, id === 'background');
        break;
      case 'stop':
      case 'halt':
        change(t, 'stop').catch(report);
        break;
      case 'retry': {
        const prompt = t.chat.findLast((x) => x[0] === 'You')?.[1] || t.request;
        if (prompt) send(t, prompt, false);
        else note('Enter the request to try again');
        break;
      }
      case 'preview':
        api('studio', { op: 'preview', slug: t.slug, file: t.files[Number(spec.split(':')[2])] })
          .then(({ url }) => {
            popup(
              'Preview',
              '<iframe title="Task preview" sandbox="allow-scripts" referrerpolicy="no-referrer" src="' +
                esc(url) +
                '"></iframe>',
            );
            dialog.querySelector('iframe').focus();
            dialog.addEventListener('close', () => dialog.querySelector('iframe')?.remove(), {
              once: true,
            });
          })
          .catch(report);
        break;
      case 'handoff':
        popup(
          'Stop the run and resume in your terminal?',
          '<p>This stops the entire workflow, including pending steps. Files are kept.</p>' +
            button('transfer:' + t.id, 'Stop and resume', 'primary'),
        );
        break;
      case 'transfer':
      case 'terminal':
        guarded(async () => {
          const result = await api('studio', {
            op: a === 'transfer' ? 'handoff' : 'terminal',
            slug: t.slug,
          });
          note(result.output);
          await sync();
          paint();
        });
        break;
      case 'newTerminal':
        guarded(async () => {
          if (await check(t.agent))
            note((await api('open', { slug: t.slug, harness: codes[t.agent] })).output);
        });
        break;
      case 'attach': {
        if (quick && globalThis.webkit?.messageHandlers?.focusflow) {
          globalThis.webkit.messageHandlers.focusflow.postMessage('files');
          break;
        }
        const picker = document.createElement('input');
        picker.type = 'file';
        picker.multiple = true;
        picker.onchange = () => Array.from(picker.files).forEach(attach);
        picker.click();
        break;
      }
      case 'capture':
        globalThis.webkit?.messageHandlers.focusflow.postMessage('capture');
        break;
      case 'settings':
        preferencesView.show();
        break;
      case 'projectSettings':
        preferencesView.project(Number(id));
        break;
      case 'options':
        preferencesView.show(2);
        break;
      default:
        return false;
    }
    return true;
  }
  function links(t) {
    const relatives = data.tasks.filter((x) => x.job?.parent === t.slug || x.slug === t.job?.parent);
    const final =
      t.job?.state === 'done'
        ? t.chat.findLast((x) => x[0] !== 'You' && !x[0].startsWith('Verification'))
        : null;
    if (t.archived) return '<p>Archived · Read only</p>';
    return (
      (final
        ? '<details class="delivery" open><summary>Delivered</summary><p>' +
          esc(final[1]) +
          '</p></details>'
        : '') +
      (t.files || [])
        .map((f, i) => button('preview:' + t.id + ':' + i, 'Preview ' + esc(f), 'primary'))
        .join('') +
      (t.assignments?.length
        ? '<details><summary>Agent choices</summary>' +
          t.assignments
            .map((x) => '<p>' + esc(x.agent + ' · ' + x.role + ' — ' + x.reason) + '</p>')
            .join('') +
          '</details>'
        : '') +
      (t.updates?.length
        ? '<details><summary>Task updates · ' +
          t.updates.length +
          '</summary>' +
          t.updates.map((n) => '<p>' + esc(n.date) + '<br>' + esc(n.text) + '</p>').join('') +
          '</details>'
        : '') +
      (t.warning ? '<p>' + esc(t.warning) + '</p>' : '') +
      (t.job?.state === 'blocked'
        ? '<p>' + esc(t.job.info) + '</p>' + button('retry:' + t.id, 'Retry in chat', 'small muted')
        : '') +
      relatives
        .map((x) => button('go:task/' + x.id, esc(x.title) + ' · ' + esc(x.job?.state), 'choice'))
        .join('') +
      (streams.has(t.id)
        ? button('handoff:' + t.id, 'Take over in terminal', 'quiet')
        : t.job || t.hasSession || t.live
          ? button('terminal:' + t.id, t.live ? 'Focus terminal' : 'Resume in terminal', 'quiet')
          : button('newTerminal:' + t.id, 'Start terminal session', 'small muted'))
    );
  }
  async function poll() {
    if (busy || polling || dialog.open) return;
    polling = true;
    try {
      const [j, n] = await Promise.all([api('studio'), api('needs-you')]);
      if (stamp !== JSON.stringify(j.jobs) || needStamp !== JSON.stringify(n.items.map((x) => [x.key, x.fp]))) {
        await sync();
        paint();
        if (active()) await load(active());
      }
    } catch (e) {
      report(e);
    } finally {
      polling = false;
    }
  }
  let hits = [],
    searchTimer;
  function search(q) {
    hits = [];
    clearTimeout(searchTimer);
    if (!q.trim()) return;
    searchTimer = setTimeout(async () => {
      try {
        const result = await api('studio?q=' + encodeURIComponent(q.trim()));
        if (filter === q && $('#results')) {
          hits = result.matches;
          $('#results').innerHTML = groups(listFor(route()));
        }
      } catch (e) {
        report(e);
      }
    }, 180);
  }
  function read(t) {
    t.readAt = t.job.at;
    api('studio', { op: 'read', slug: t.slug, at: t.readAt }).catch(report);
  }
  async function attach(file) {
    if (file.size > 8 * 1024 * 1024 || !file.size) return note('Choose a nonempty file under 8 MB');
    const field = $('#request') || $('#draft');
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const result = await api('studio/attachment', {
          name: file.name,
          content: reader.result.split(',')[1],
        });
        if (field.isConnected) globalThis.attachFocusFile(result.file);
        else note('Attachment saved. Drop it again in the current task.');
      } catch (e) {
        report(e);
      }
    };
    reader.readAsDataURL(file);
  }
  function resizeComposer() {
    const field = $('#request');
    if (!field) return;
    field.rows = Math.min(6, Math.max(1, field.value.split('\n').length));
    while (field.rows < 6 && field.scrollHeight > field.clientHeight + 1) field.rows++;
    globalThis.webkit?.messageHandlers.focusflow.postMessage({ height: $('#launch').offsetHeight });
  }
  function compose() {
    const d = launchDraft();
    const disabled = d.text.trim() ? '' : 'disabled';
    shell.innerHTML = `<form id="launch" class="spot">
      <div class="spot-entry"><img src="/ui/favicon.svg" alt="" width="28" height="28">
      <textarea id="request" rows="1" placeholder="Ask anything…" aria-label="Task" required>${esc(d.text)}</textarea></div>
      <div class="spot-actions">
      <label>${glyph('terminal')}<select id="launchAgent" aria-label="Agent">${agents.map((a, i) => option(i, a, d.agent)).join('')}</select>${glyph('chevronDown')}</label>
      <label>${glyph('folder')}<select id="launchProject" aria-label="Project">${projectOptions(d.project)}</select>${glyph('chevronDown')}</label>
      <span class="grow"></span>
      ${icon('attach', 'plus', 'Attach files')}
      ${button('capture', '<svg viewBox="0 0 24 24"><path d="M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5"/><circle cx="12" cy="12" r="4"/></svg>', 'icon', 'Capture screenshot')}
      <button class="background-action" type="submit" value="background" title="Run in background (⌘ ⇧ Return)" aria-label="Run in background" ${disabled}>${glyph('bolt')}</button>
      <button class="launch-submit" type="submit" value="interactive" title="Start (Return)" aria-label="Start" ${disabled}>${glyph('up')}</button>
      </div></form>`;
    resizeComposer();
    $('#request').focus();
  }
  async function boot() {
    try {
      if (quick) {
        document.documentElement.classList.add('quick');
        document.addEventListener('input', resizeComposer);
      }
      preferencesView.appearance();
      if (quick) {
        const inherit = () => {
          try {
            const shared = JSON.parse(localStorage.getItem('focusflow.studio.v1') || '{}');
            for (const k of ['defaultAgent', 'models', 'budget', 'appearance', 'reduce'])
              if (shared[k] !== undefined) data[k] = shared[k];
            if (!data.launch?.text && data.defaultAgent !== undefined)
              launchDraft().agent = data.defaultAgent;
            preferencesView.appearance();
          } catch {}
        };
        inherit();
        addEventListener('storage', inherit);
        dialog.addEventListener?.('close', () => resizeComposer());
      }
      await sync();
      draw();
      menuRoute();
      api('agents')
        .then(({ agents: list }) => {
          if (
            !quick &&
            !data.onboarded &&
            !dialog.open &&
            !data.tasks.length &&
            !launchDraft().text &&
            !list.some((x) => x.state === 'ready')
          ) {
            data.onboarded = true;
            save();
            popup(
              'Connect your agents',
              list.map(preferencesView.provider).join('') +
                button('close', 'Continue without connecting', 'quiet'),
            );
          }
        })
        .catch(report);
      for (const event of ['dragover', 'drop', 'paste'])
        document.addEventListener(event, (e) => {
          const transfer = e.clipboardData || e.dataTransfer;
          if (
            !transfer ||
            (!$('#request') && !$('#draft')) ||
            !Array.from(transfer.types).includes('Files')
          )
            return;
          e.preventDefault();
          if (event !== 'dragover') for (const file of transfer.files) attach(file);
        });
      if (!quick) setInterval(poll, 2500);
      for (const [event, command] of [
        ['new-task', 'new'],
        ['new-project', 'newProject'],
        ['search', 'search'],
      ]) {
        addEventListener('ff:' + event, () => globalThis.action(command));
      }
      addEventListener('hashchange', menuRoute);
      addEventListener('focus', () => {
        if (!busy && !dialog.open)
          sync()
            .then(() => {
              const missing = !quick && active() && !$('#draft') && !active().chat.length;
              paint();
              if (missing) load(active());
            })
            .catch(report);
      });
      document.addEventListener('change', (e) => {
        if (e.target.id === 'team') {
          data.team = e.target.value === 'team';
          save();
        }
        if (e.target.id === 'model') data.modelAgent = active()?.agent ?? launchDraft().agent;
        if (['budget', 'model'].includes(e.target.id)) {
          data[e.target.id] = e.target.value.trim();
          save();
        }
        if (e.target.id === 'launchAgent') {
          check(Number(e.target.value), false).catch(report);
          delete data.model;
          save();
        }
      });
      document.addEventListener('keydown', (e) => {
        if (quick && e.key === 'Escape' && !dialog.open)
          globalThis.webkit?.messageHandlers.focusflow.postMessage('close');
      });
    } catch (e) {
      recover(e.message);
    }
  }
  return {
    quick,
    api,
    recover,
    projects: () => projects,
    check,
    compose,
    boot,
    read,
    search,
    matches: (t) => hits.includes(t.slug),
    launch,
    action,
    project,
    send,
    load,
    preferences,
    route,
    edit,
    links,
    tools: () => button('newProject', '+', 'small', 'Create project'),
    extras: () =>
      button('attach', 'Attach', 'small muted') +
      button('options', 'Run settings', 'small muted') +
      (globalThis.webkit?.messageHandlers?.focusflow
        ? button('capture', 'Screenshot', 'small muted')
        : ''),
  };
})();

globalThis.attachFocusFile = (file) => {
  const field = $('#request') || $('#draft');
  if (!field) return;
  field.value += '\nAttachment: ' + file + '\n';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.focus();
};
