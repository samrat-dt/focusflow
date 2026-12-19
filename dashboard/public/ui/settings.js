'use strict';
const preferencesView = (() => {
  const sections = [
    'General',
    'Agents',
    'Delegation',
    'Notifications',
    'Memory',
    'Workflows',
    'Data & privacy',
    'Advanced',
  ];

  let current = 0,
    generation = 0;
  const api = (...args) => studioApi.api(...args);
  const row = (label, control = '', detail = '') =>
    '<div class="preference"><div><strong>' +
    esc(label) +
    '</strong>' +
    (detail ? '<p>' + esc(detail) + '</p>' : '') +
    '</div>' +
    control +
    '</div>';
  const select = (name, values, value) =>
    '<select aria-label="' +
    esc(name) +
    '" data-setting="' +
    name +
    '">' +
    values.map(([v, l]) => option(String(v), l, String(value))).join('') +
    '</select>';
  const input = (name, value = '', type = 'text') =>
    '<input aria-label="' +
    esc(name) +
    '" type="' +
    type +
    '" data-setting="' +
    name +
    '" value="' +
    esc(value) +
    '">';
  const toggle = (name, on) =>
    select(
      name,
      [
        [true, 'On'],
        [false, 'Off'],
      ],
      !!on,
    );
  const act = (name, label, arg = '') =>
    '<button type="button" class="quiet" data-pref="' +
    name +
    '" data-arg="' +
    esc(arg) +
    '">' +
    esc(label) +
    '</button>';
  const codes = ['claude', 'codex', 'grok'];
  function provider(r) {
    const label = agents[codes.indexOf(r.agent)];
    const setup = ['not installed', 'update required', 'configuration error'].includes(r.state);
    return row(
      label + ' · ' + r.state,
      act(
        setup ? 'setup' : 'login',
        setup ? (r.file ? 'Update / repair' : 'Install') : r.state === 'ready' ? 'Reconnect' : 'Sign in',
        r.agent,
      ),
      [
        r.account,
        r.version,
        r.file,
        r.state === 'unknown'
          ? 'This CLI could not confirm account status. You can still try a request.'
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    );
  }
  async function content(index) {
    if (index === 0 || index === 3) {
      const { settings: s } = await api('settings');
      if (index === 0)
        return (
          row(
            'Default agent',
            select(
              'defaultAgent',
              agents.map((a, i) => [i, a]),
              data.defaultAgent ?? 1,
            ),
          ) +
          row(
            'Terminal',
            select(
              'terminal_app',
              [
                ['iTerm2', 'iTerm2'],
                ['Terminal.app', 'Terminal'],
              ],
              s.terminal_app,
            ),
          ) +
          row(
            'Appearance',
            select(
              'appearance',
              [
                ['graphite', 'Graphite'],
                ['contrast', 'High contrast'],
              ],
              data.appearance || 'graphite',
            ),
          ) +
          row('Reduced motion', toggle('reduce', data.reduce)) +
          row(
            'Floating composer',
            '',
            '⌥ Space · Return to send · ⇧ Return for another line · ⌘ ⇧ Return to run in the background',
          ) +
          row(
            'Launch at login',
            act('startup', 'Open Login Items'),
            'Add Focusflow.app to Open at Login in macOS.',
          )
        );
      return (
        row('Desktop notifications', toggle('notifications', s.notifications)) +
        row(
          'Quiet hours',
          input('quiet_hours', s.quiet_hours ?? ''),
          '24-hour time, for example 22:00-08:00',
        ) +
        row(
          'Stalled after',
          input('stall_minutes', s.stall_minutes, 'number'),
          'Minutes without activity',
        )
      );
    }
    if (index === 1) {
      const { agents: list } = await api('agents?fresh=1');
      return (
        list
          .map(
            (r) =>
              provider(r) +
              row(
                'Include in team',
                toggle('allow-' + r.agent, data.excluded?.includes(r.agent) !== true),
              ) +
              row(
                'Default model',
                input('model-' + r.agent, data.models?.[r.agent]),
                r.models?.length
                  ? 'Local model list · ' + r.models.join(', ')
                  : 'Enter a model ID or leave blank for the CLI default',
              ),
          )
          .join('') +
        row(
          'Credentials stay with the CLI',
          act('refresh', 'Check again'),
          'Complete sign-in in your terminal, then return here. Usage and account limits are shown only when confirmed.',
        )
      );
    }
    if (index === 2)
      return (
        row(
          'Background effort',
          select(
            'budget',
            [
              ['efficient', 'Efficient'],
              ['balanced', 'Balanced'],
              ['thorough', 'Thorough'],
            ],
            data.budget || 'balanced',
          ),
          'Up to 0, 2 or 4 sequential subtasks. One verification and at most one repair per step.',
        ) +
        row(
          'Delegation',
          select(
            'team',
            [
              [false, 'Selected agent'],
              [true, 'Team'],
            ],
            !!data.team,
          ),
          'Team mode shares task context, notes, files and outputs with eligible providers. Calls may incur charges.',
        ) +
        row(
          'Time limits',
          '',
          '10 minutes per call and up to 30 minutes per workflow. Project limits can shorten the run.',
        ) +
        row(
          'Routing',
          '',
          'Workers are selected by verified results for the role. Another eligible agent checks the result when available.',
        )
      );
    if (index === 4) {
      const { memories } = await api('memories?all=1');
      return (
        '<p>Pinned memories are included with requests in their scope.</p><textarea id="remember" rows="3" placeholder="Remember a preference…" aria-label="Memory"></textarea><div class="pref-tools"><select id="scopeMemory" aria-label="Memory scope">' +
        option('global', 'Everywhere', 'global') +
        studioApi
          .projects()
          .map((p) => option('project/' + p.slug, p.name, ''))
          .join('') +
        data.tasks.map((t) => option('task/' + t.slug, 'Task · ' + t.title, '')).join('') +
        '</select>' +
        act('remember', 'Save memory') +
        '</div>' +
        (memories || [])
          .map((m) =>
            row(
              m.body,
              act(m.pinned ? 'unpin' : 'pin', m.pinned ? 'Unpin' : 'Pin', m.id),
              m.project || m.task || m.scope,
            ),
          )
          .join('')
      );
    }
    if (index === 5) {
      const [{ projects }, { status }] = await Promise.all([api('projects/overview'), api('scheduler')]);
      const running = status.endsWith('installed and loaded');
      return (
        row(
          'Saved prompts',
          act('prompts', 'Open library'),
          (data.prompts || []).length + ' reusable prompts',
        ) +
        row(
          'Scheduler',
          act(running ? 'uninstall' : 'install', running ? 'Disable schedules' : 'Enable schedules'),
          status,
        ) +
        row(
          'Project schedules',
          '',
          'Scheduled project checks use Claude Code. Enabling a schedule may incur provider charges.',
        ) +
        projects
          .map((p) =>
            row(
              p.name,
              p.schedule
                ? act('unschedule', 'Stop schedule', p.slug)
                : '<div class="pref-tools"><select aria-label="Interval"><option value="1d">Daily</option><option value="1w">Weekly</option><option value="12h">Every 12 hours</option></select>' +
                    act('schedule', 'Schedule', p.slug) +
                    '</div>',
              p.schedule ? p.schedule.status + ' · ' + p.schedule.every : 'Unscheduled',
            ),
          )
          .join('')
      );
    }
    if (index === 6)
      return (
        row(
          'Back up workspace',
          act('backup', 'Back up now'),
          'Local archive of tasks, history and projects. Browser preferences are separate.',
        ) +
        row(
          'Export conversations',
          act('export', 'Export JSON'),
          'Saves available messages and task details on this device. Keep the export private.',
        ) +
        row(
          'Context sharing',
          '',
          'Sending a message shares recent history and task notes with the chosen provider. Attachments are stored locally.',
        ) +
        row('Archived work', act('archive', 'Browse'), 'Read saved tasks without starting an agent.')
      );
    const health = await api('health');
    return (
      row('Local dashboard', act('doctor', 'Run diagnostics'), health.last_error || 'Connected') +
      row('Refresh tasks', act('refreshTasks', 'Refresh now')) +
      row(
        'Recovery',
        act('reconnect', 'Reconnect'),
        'Open FocusFlow again from Applications or use the link from npm run url inside the dashboard directory.',
      ) +
      row('Shortcuts', '', '⌘ K Search · ⌘ J New task · ⌘ 1–4 Navigate · F Focus · Escape Back') +
      '<pre id="diagnostics"></pre>'
    );
  }
  async function project(i) {
    try {
      const p = studioApi.projects()[i];
      const { projects } = await api('projects/overview');
      const value = projects.find((x) => x.slug === p.slug);
      if (!value) throw Error('Project unavailable');
      popup(
        p.name,
        row('Working folder', '', value.work_dir || 'Per task') +
          row(
            'Allow background work',
            select(
              'runs-' + p.slug,
              [
                [true, 'On'],
                [false, 'Off'],
              ],
              value.runs.on,
            ),
          ) +
          row(
            'Maximum minutes',
            input('limit-' + p.slug, Math.min(value.runs.limit_minutes || 30, 30), 'number'),
          ) +
          row('Schedule', act('tab', 'Workflows', '5'), value.schedule?.every || 'Unscheduled') +
          row('Project memory', act('tab', 'Memory', '4')) +
          '<p id="prefStatus"></p>',
      );
    } catch (e) {
      error(e);
    }
  }
  function show(index = 0) {
    current = index;
    const n = ++generation;
    popup(
      'Settings',
      '<div class="preferences"><aside>' +
        sections
          .map(
            (s, i) =>
              '<button data-pref="tab" data-arg="' +
              i +
              '" aria-current="' +
              (index === i) +
              '">' +
              s +
              '</button>',
          )
          .join('') +
        '</aside><section><h2>' +
        esc(sections[index]) +
        '</h2><div id="prefContent">Loading…</div><p id="prefStatus" role="status"></p></section></div>',
    );
    content(index)
      .then((html) => {
        if (n === generation && $('#prefContent')) $('#prefContent').innerHTML = html;
      })
      .catch(error);
  }
  function error(e) {
    if ($('#prefStatus') && dialog.open) $('#prefStatus').textContent = e.message;
    else note(e.message);
  }
  function appearance() {
    document.documentElement.classList.toggle('contrast', data.appearance === 'contrast');
    document.documentElement.classList.toggle('reduce', !!data.reduce);
  }
  async function change(el) {
    const name = el.dataset.setting,
      v = el.value;
    if (!name) return;
    if (name.startsWith('runs-') || name.startsWith('limit-')) {
      const limit = name.startsWith('limit-');
      if (limit && (!Number.isInteger(Number(v)) || Number(v) < 1 || Number(v) > 30))
        throw Error('Choose 1 to 30 minutes');
      await api(
        'projects/' + name.slice(limit ? 6 : 5) + '/action',
        limit ? { action: 'runs', limit_minutes: Number(v) } : { action: 'runs', on: v === 'true' },
      );
    } else if (['terminal_app', 'notifications', 'quiet_hours', 'stall_minutes'].includes(name))
      await api('settings', {
        [name]: name === 'notifications' ? v === 'true' : name === 'stall_minutes' ? Number(v) : v,
      });
    else if (name.startsWith('model-')) (data.models ??= {})[name.slice(6)] = v.trim();
    else if (name.startsWith('allow-')) {
      const set = new Set(data.excluded || []);
      if (v === 'true') set.delete(name.slice(6));
      else set.add(name.slice(6));
      data.excluded = [...set];
    } else if (name === 'defaultAgent') {
      data.defaultAgent = Number(v);
      if (!launchDraft().text) {
        launchDraft().agent = data.defaultAgent;
        draw();
      }
    } else data[name] = ['team', 'reduce'].includes(name) ? v === 'true' : v;
    appearance();
    save();
    if ($('#prefStatus')) $('#prefStatus').textContent = 'Saved';
  }
  async function click(el) {
    const a = el.dataset.pref,
      id = el.dataset.arg;
    if (a === 'tab') return show(Number(id));
    if (a === 'refresh') return show(current);
    if (a === 'startup') {
      await api('login-items', {});
      return;
    }
    if (a === 'login' || a === 'setup') {
      await api('agents', { agent: id, action: a });
      error(
        Error(
          a === 'login'
            ? 'Finish signing in, then check again.'
            : 'Follow the provider instructions, then check again.',
        ),
      );
      return;
    }
    if (a === 'prompts') {
      dialog.close();
      action('library');
      return;
    }
    if (a === 'archive') {
      dialog.close();
      go('archive');
      return;
    }
    if (a === 'remember') {
      const [scope, slug] = $('#scopeMemory').value.split('/');
      await api('memories/new', { text: $('#remember').value, scope, [scope]: slug });
      return show(4);
    }
    if (['pin', 'unpin'].includes(a)) {
      await api('memories/' + id + '/' + a, {});
      return show(4);
    }
    if (['install', 'uninstall'].includes(a)) {
      await api('scheduler', { action: a });
      return show(5);
    }
    if (['schedule', 'unschedule'].includes(a)) {
      await api('projects/' + id + '/action', {
        action: a,
        every: el.parentElement.querySelector('select')?.value,
      });
      return show(5);
    }
    if (a === 'backup') {
      await api('backup', {});
      error(Error('Local backup created.'));
      return;
    }
    if (a === 'doctor') {
      $('#diagnostics').textContent = JSON.stringify(await api('doctor'), null, 2);
      return;
    }
    if (a === 'refreshTasks') {
      await api('refresh', {});
      location.reload();
      return;
    }
    if (a === 'reconnect') {
      dialog.close();
      studioApi.recover('Enter the dashboard access key.');
      return;
    }
    if (a === 'export') {
      const rows = [];
      for (const t of data.tasks) {
        error(Error('Exporting ' + (rows.length + 1) + ' of ' + data.tasks.length));
        const h = await api('history?slug=' + t.slug);
        rows.push({ slug: t.slug, title: t.title, history: h });
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(rows)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'FocusFlow.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      error(Error('Export prepared.'));
    }
  }
  document.addEventListener('change', (e) => {
    if (e.target.dataset?.setting) change(e.target).catch(error);
  });
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-pref]');
    if (!el) return;
    el.disabled = true;
    click(el)
      .catch(error)
      .finally(() => (el.disabled = false));
  });
  return { show, provider, appearance, project };
})();
