// Inbox grouping. Pure: app tasks, /api/needs-you items and full message bodies in, three lists out.
globalThis.inboxSections = ({ tasks, needs = [], messages = {}, now = Date.now() }) => {
  const bySlug = new Map(tasks.filter((t) => !t.archived).map((t) => [t.slug, t]));
  const items = needs.filter((n) => bySlug.has(n.slug));
  const inReview = new Set(items.filter((n) => n.kind === 'review').map((n) => n.slug));
  const used = new Set(inReview);
  const entry = (task, detail) => {
    used.add(task.slug);
    return { task, text: messages[task.slug] || detail || '', more: 0 };
  };

  const attention = items
    .filter((n) => n.kind !== 'review' && !inReview.has(n.slug))
    .flatMap((n) => (used.has(n.slug) ? [] : [entry(bySlug.get(n.slug), n.detail)]));
  for (const t of bySlug.values())
    if (!used.has(t.slug) && t.status !== 'done' && ['blocked', 'failed'].includes(t.job?.state))
      attention.push(entry(t, t.job.info));

  // One row per project; the task that sent a message leads.
  const groups = new Map();
  for (const slug of inReview) {
    const t = bySlug.get(slug);
    const key = t.project >= 0 ? t.project : slug;
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const review = [...groups.values()].map((group) => {
    group.sort((a, b) => !!messages[b.slug] - !!messages[a.slug] || a.slug.length - b.slug.length);
    return { ...entry(group[0], 'Ready for your approval'), more: group.length - 1 };
  });

  const completed = [...bySlug.values()]
    .filter(
      (t) =>
        !used.has(t.slug) &&
        ((t.status === 'done' && now - t.at < 7 * 864e5) || (t.unread && t.job?.state === 'done')),
    )
    .sort((a, b) => b.at - a.at)
    .map((t) => entry(t, t.job?.info));

  return { attention, review, completed };
};
