import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testCtx } from './helpers.mjs';
import { triageText } from '../src/service.mjs';

const HOUR = 3600 * 1000;

test('keyword triage', () => {
  assert.deepEqual(triageText('I think my account was hacked'), { priority: 'urgent', tags: ['security'] });
  assert.deepEqual(triageText('I was charged twice, need a refund'), { priority: 'high', tags: ['billing'] });
  assert.equal(triageText('where is my order?').priority, 'normal');
  assert.equal(triageText('how do I change my name').priority, 'low');
  assert.equal(triageText('hello there').priority, 'normal');
});

test('inbox -> tickets -> DM draft -> approval stamps first response', async () => {
  const { run } = testCtx();
  await run('inbox_relay', { from: '@sam', text: 'the app is down for me', channel: 'mention', external_id: '1800000000000000001', service: 'support' });
  await run('inbox_relay', { from: '@lee', text: 'how do i export my data?' });
  let r = await run('support_ingest_inbox', {});
  assert.equal(r.created, 1);
  r = await run('support_ingest_inbox', { include_new: true });
  assert.equal(r.created, 1);
  assert.equal((await run('support_ingest_inbox', { include_new: true })).created, 0, 'no duplicates');
  const list = await run('support_list_tickets', {});
  assert.deepEqual(list.map((t) => [t.customer, t.priority]), [['sam', 'urgent'], ['lee', 'low']]);
  assert.equal(list[0].body.untrusted, true);
  const d = await run('support_draft_reply', { id: list[1].id, text: 'Settings > Export. Shout if it fails!' });
  assert.equal(d.draft.kind, 'dm');
  assert.equal((await run('support_get_ticket', { id: list[1].id })).status, 'pending');
  await run('queue_approve', { id: d.draft.queued, approved_by: 'owner' });
  const t = await run('support_get_ticket', { id: list[1].id });
  assert.ok(t.first_response_at);
  assert.equal(t.sla.firstResponse.state, 'met');
});

test('public reply threads under the X post id; refused without one', async () => {
  const { run } = testCtx();
  const a = await run('support_open_ticket', { customer: 'sam', body: 'bug: crash on login', channel: 'mention', external_id: '1800000000000000002' });
  const r = await run('support_draft_reply', { id: a.id, text: 'Sorry! Fix rolling out now.', public: true });
  assert.equal(r.draft.kind, 'reply');
  assert.match(r.draft.text, /^@sam /);
  const [q] = await run('queue_list', {});
  assert.equal(q.in_reply_to, '1800000000000000002');
  const b = await run('support_open_ticket', { customer: 'kim', body: 'question' });
  await assert.rejects(run('support_draft_reply', { id: b.id, text: 'hi', public: true }), /no X post id/);
});

test('SLA: at-risk then breached, custom targets, resolution met', async () => {
  const { run, ctx } = testCtx();
  await run('support_configure_sla', { priority: 'high', first_response_hours: 2, resolution_hours: 10 });
  const t = await run('support_open_ticket', { customer: 'ann', body: 'payment failed', priority: 'high' });
  assert.equal(t.sla.firstResponse.state, 'ok');
  ctx.advance(1.7 * HOUR);
  assert.equal((await run('support_sla_report', {})).atRisk.length, 1);
  ctx.advance(1 * HOUR);
  const rep = await run('support_sla_report', {});
  assert.equal(rep.breached.length, 1);
  assert.equal(rep.breached[0].sla.firstResponse.state, 'breached');
  await run('support_set_status', { id: t.id, status: 'resolved' });
  const done = await run('support_sla_report', {});
  assert.equal(done.closed.total, 1);
  assert.equal(done.closed.resolutionMet, 1);
  assert.equal(done.closed.firstResponseMissed, 1);
  await assert.rejects(run('support_configure_sla', { priority: 'low', first_response_hours: 5, resolution_hours: 1 }), /resolution_hours/);
});

test('notes stay internal; card numbers in tickets are removed', async () => {
  const { run } = testCtx();
  const t = await run('support_open_ticket', { customer: 'ann', body: 'my card 4242 4242 4242 4242 was charged twice' });
  assert.doesNotMatch(t.body.text, /4242/);
  await run('support_add_note', { id: t.id, text: 'check provider dashboard' });
  const full = await run('support_get_ticket', { id: t.id });
  assert.equal(full.notes[0].kind, 'internal');
  assert.equal((await run('queue_list', {})).length, 0);
});

test('closing a ticket cancels its pending outbox drafts', async () => {
  const { run } = testCtx();
  const t = await run('support_open_ticket', { customer: 'sam', body: 'hello' });
  const d = await run('support_draft_reply', { id: t.id, text: 'we are looking into this' });
  assert.equal(typeof d.draft.queued, 'number');
  const closed = await run('support_set_status', { id: t.id, status: 'closed' });
  assert.equal(closed.cancelledDrafts[0].id, d.draft.queued);
  assert.equal(closed.cancelledDrafts[0].status, 'rejected');
  const items = await run('queue_list', {});
  assert.equal(items.length, 1);
  assert.equal(items[0].status, 'rejected');
  assert.equal(items[0].decision_note, `ticket #${t.id} closed`);
  await assert.rejects(run('queue_approve', { id: items[0].id, approved_by: 'owner' }), /is rejected/);
});

test('a ticket closed or resolved without a reply is a missed first response immediately', async () => {
  const { run } = testCtx();
  const closed = await run('support_open_ticket', { customer: 'ann', body: 'question', priority: 'low' });
  assert.equal(closed.sla.firstResponse.state, 'ok');
  const afterClose = await run('support_set_status', { id: closed.id, status: 'closed' });
  assert.equal(afterClose.sla.firstResponse.state, 'missed');
  const resolved = await run('support_open_ticket', { customer: 'kim', body: 'another question', priority: 'low' });
  const afterResolve = await run('support_set_status', { id: resolved.id, status: 'resolved' });
  assert.equal(afterResolve.sla.firstResponse.state, 'missed');
  const rep = await run('support_sla_report', {});
  assert.equal(rep.closed.total, 2);
  assert.equal(rep.closed.firstResponseMissed, 2);
});
