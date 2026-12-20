import test from 'node:test';
import assert from 'node:assert/strict';
await import('../public/ui/sections.js');

const now = Date.parse('2026-12-20T12:00:00Z');
const task = (slug, extra = {}) => ({ slug, title: slug, status: 'progress', project: -1, at: now, ...extra });

test('splits the inbox into attention, review and completed', () => {
  const tasks = [
    task('a', { project: 0 }),
    task('a-m0', { project: 0 }),
    task('ask'),
    task('stuck', { job: { state: 'blocked', info: 'No access' } }),
    task('shipped', { status: 'done' }),
    task('old', { status: 'done', at: now - 8 * 864e5 }),
    task('replied', { unread: true, job: { state: 'done', info: 'Answer' } }),
  ];
  const needs = [
    { kind: 'question', slug: 'a', detail: 'cut…' },
    { kind: 'review', slug: 'a-m0', detail: 'Ready for your approval' },
    { kind: 'review', slug: 'a', detail: 'Ready for your approval' },
    { kind: 'question', slug: 'ask', detail: 'Which one?' },
    { kind: 'review', slug: 'gone', detail: 'not listed in the app' },
  ];
  const s = globalThis.inboxSections({ tasks, needs, messages: { a: 'Full message' }, now });
  assert.deepEqual(
    s.attention.map((x) => [x.task.slug, x.text]),
    [['ask', 'Which one?'], ['stuck', 'No access']],
  );
  assert.deepEqual(
    s.review.map((x) => [x.task.slug, x.text, x.more]),
    [['a', 'Full message', 1]],
  );
  assert.deepEqual(
    s.completed.map((x) => x.task.slug),
    ['shipped', 'replied'],
  );
});

test('empty data gives three empty sections', () => {
  assert.deepEqual(globalThis.inboxSections({ tasks: [], now }), { attention: [], review: [], completed: [] });
});
