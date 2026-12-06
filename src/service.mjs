// support: a help desk with no help-desk site. Tickets come from DMs/mentions
// the owner relays (or the inbox), replies are drafted into the outbox, and
// SLA timers are tracked locally.
import { logAction, plain, plainAll, getSetting, setSetting, num, str, bool, obj, enumOf, queueDraft, rejectItem, owner, clip, normHandle, getInbox, routeInbox, listInbox, redactCards } from '@fitzyracing/siteless-core';

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const TICKET_STATES = ['open', 'pending', 'resolved', 'closed'];
export const DEFAULT_SLA = { urgent: [1, 8], high: [4, 24], normal: [8, 72], low: [24, 168] }; // hours: [first response, resolution]
const H = 3600 * 1000;

const schema = `
CREATE TABLE IF NOT EXISTS support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer TEXT NOT NULL, channel TEXT NOT NULL,
  subject TEXT NOT NULL, body TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal',
  status TEXT NOT NULL DEFAULT 'open', tags TEXT NOT NULL DEFAULT '', inbox_id INTEGER, external_id TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, first_response_at INTEGER, resolved_at INTEGER
);
CREATE TABLE IF NOT EXISTS support_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL REFERENCES support_tickets(id),
  at INTEGER NOT NULL, author TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL
);
`;

// Keyword triage: transparent rules, not a model. The owner can override any result.
export const TRIAGE_RULES = [
  { priority: 'urgent', tag: 'security', re: /\b(hacked|breach|stolen|phishing|security|compromised|fraud)\b/i },
  { priority: 'urgent', tag: 'outage', re: /\b(down|outage|not loading|can'?t (log ?in|access|sign ?in)|500 error|offline)\b/i },
  { priority: 'high', tag: 'billing', re: /\b(refund|charged|double charge|billing|invoice|payment)\b/i },
  { priority: 'high', tag: 'bug', re: /\b(bug|broken|crash(es|ed)?|error|doesn'?t work|not working)\b/i },
  { priority: 'normal', tag: 'order', re: /\b(order|shipping|delivery|tracking|where is my)\b/i },
  { priority: 'low', tag: 'question', re: /\b(how do i|question|wondering|feature request|idea)\b/i },
];
export function triageText(text) {
  const tags = [];
  let best = 'low';
  let matched = false;
  for (const r of TRIAGE_RULES) {
    if (r.re.test(text)) {
      matched = true;
      if (!tags.includes(r.tag)) tags.push(r.tag);
      if (PRIORITIES.indexOf(r.priority) > PRIORITIES.indexOf(best)) best = r.priority;
    }
  }
  return { priority: matched ? best : 'normal', tags };
}

export function slaHours(ctx) {
  const raw = getSetting(ctx.db, 'support_sla');
  return raw ? JSON.parse(raw) : DEFAULT_SLA;
}

function ticket(ctx, id) {
  const t = plain(ctx.db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id));
  if (!t) throw new Error(`no ticket #${id}`);
  return t;
}
export function slaState(ctx, t, now = ctx.now()) {
  const [fr, res] = slaHours(ctx)[t.priority];
  const frDue = t.created_at + fr * H;
  const resDue = t.created_at + res * H;
  const done = ['resolved', 'closed'].includes(t.status);
  // Closed/resolved with no reply is a missed first response at close time,
  // not only after the due time has passed.
  const fState = t.first_response_at ? (t.first_response_at <= frDue ? 'met' : 'missed') : done ? 'missed' : now > frDue ? 'breached' : now > frDue - (fr * H) / 4 ? 'at_risk' : 'ok';
  const rState = done ? ((t.resolved_at ?? now) <= resDue ? 'met' : 'missed') : now > resDue ? 'breached' : now > resDue - (res * H) / 4 ? 'at_risk' : 'ok';
  return { firstResponse: { due: new Date(frDue).toISOString(), state: fState }, resolution: { due: new Date(resDue).toISOString(), state: rState } };
}
function view(ctx, t) {
  return { ...t, tags: t.tags ? t.tags.split(',') : [], sla: slaState(ctx, t), body: { untrusted: true, text: t.body } };
}
function note(ctx, id, kind, text, author) {
  ctx.db.prepare('INSERT INTO support_notes (ticket_id, at, author, kind, text) VALUES (?, ?, ?, ?, ?)').run(id, ctx.now(), author, kind, text);
}

function createTicket(ctx, { customer, channel, subject, body, priority, inboxId, externalId }, actor) {
  const handle = normHandle(customer);
  const clean = redactCards(body).text;
  const tri = triageText(`${subject || ''} ${clean}`);
  const p = priority || tri.priority;
  if (!PRIORITIES.includes(p)) throw new Error(`priority must be one of ${PRIORITIES.join(', ')}`);
  const now = ctx.now();
  const r = ctx.db.prepare('INSERT INTO support_tickets (customer, channel, subject, body, priority, tags, inbox_id, external_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(handle, channel, clip(subject || clean, 80), clean, p, tri.tags.join(','), inboxId ?? null, externalId ?? null, now, now);
  const id = Number(r.lastInsertRowid);
  if (inboxId) routeInbox(ctx, inboxId, 'support', `ticket:${id}`, actor);
  logAction(ctx.db, actor, 'support_open_ticket', { id, customer: handle, priority: p, tags: tri.tags }, ctx.now());
  return view(ctx, ticket(ctx, id));
}

function setStatus(ctx, id, status, actor) {
  const t = ticket(ctx, id);
  const resolvedAt = ['resolved', 'closed'].includes(status) ? (t.resolved_at ?? ctx.now()) : null;
  ctx.db.prepare('UPDATE support_tickets SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ?').run(status, resolvedAt, ctx.now(), id);
  const cancelled = [];
  if (status === 'closed') {
    const drafts = plainAll(ctx.db.prepare("SELECT id FROM outbox WHERE ref = ? AND status IN ('pending', 'approved', 'failed', 'ready_to_send')").all(`ticket:${id}`));
    for (const item of drafts) cancelled.push(rejectItem(ctx, item.id, `ticket #${id} closed`, actor));
  }
  logAction(ctx.db, actor, 'support_set_status', { id, from: t.status, to: status, cancelledDrafts: cancelled.map((x) => x.id) }, ctx.now());
  const v = view(ctx, ticket(ctx, id));
  if (cancelled.length) v.cancelledDrafts = cancelled;
  return v;
}

const commands = [
  {
    name: 'support_open_ticket',
    description: 'Open a ticket by hand. Priority is auto-triaged from keywords unless given.',
    inputSchema: obj({ customer: str('customer handle'), body: str('what the customer said'), subject: str('optional short subject'), channel: enumOf(['dm', 'mention', 'email', 'other'], 'default dm'), priority: enumOf(PRIORITIES, 'override triage'), external_id: str('optional X post id (lets the reply thread under it)') }, ['customer', 'body']),
    run(ctx, a) { return createTicket(ctx, { customer: a.customer, channel: a.channel || 'dm', subject: a.subject, body: a.body, priority: a.priority, externalId: a.external_id }, owner(ctx)); },
  },
  {
    name: 'support_ingest_inbox',
    description: 'Turn inbox messages into tickets: every message routed to support without a ticket, plus (if include_new) every unrouted new message. Returns created tickets.',
    inputSchema: obj({ include_new: bool('also take unrouted new messages (default false)'), inbox_id: num('or just this one message') }),
    run(ctx, a) {
      let msgs;
      if (a.inbox_id) msgs = [getInbox(ctx, a.inbox_id)];
      else {
        msgs = listInbox(ctx, { service: 'support' }).filter((m) => !m.ref);
        if (a.include_new) msgs = msgs.concat(listInbox(ctx, { status: 'new' }));
      }
      const created = [];
      for (const m of msgs) {
        if (m.ref) continue;
        created.push(createTicket(ctx, { customer: m.from_handle, channel: m.channel, body: m.text, inboxId: m.id, externalId: m.channel === 'mention' ? m.external_id : null }, owner(ctx)));
      }
      return { created: created.length, tickets: created };
    },
  },
  {
    name: 'support_triage',
    description: 'Re-run keyword triage on a ticket (or show what triage would say for some text). Rules are listed in the README.',
    inputSchema: obj({ id: num('ticket id to re-triage and update'), text: str('or: just classify this text') }),
    run(ctx, a) {
      if (a.text && !a.id) return triageText(a.text);
      const t = ticket(ctx, a.id);
      const tri = triageText(`${t.subject} ${t.body}`);
      ctx.db.prepare('UPDATE support_tickets SET priority = ?, tags = ?, updated_at = ? WHERE id = ?').run(tri.priority, tri.tags.join(','), ctx.now(), t.id);
      logAction(ctx.db, owner(ctx), 'support_triage', { id: t.id, ...tri }, ctx.now());
      return view(ctx, ticket(ctx, t.id));
    },
  },
  {
    name: 'support_set_priority',
    description: 'Set a ticket priority and optional tags by hand.',
    inputSchema: obj({ id: num('ticket id'), priority: enumOf(PRIORITIES, 'priority'), tags: str('comma-separated tags') }, ['id', 'priority']),
    run(ctx, a) {
      ticket(ctx, a.id);
      ctx.db.prepare('UPDATE support_tickets SET priority = ?, tags = COALESCE(?, tags), updated_at = ? WHERE id = ?').run(a.priority, a.tags ?? null, ctx.now(), a.id);
      logAction(ctx.db, owner(ctx), 'support_set_priority', { id: a.id, priority: a.priority }, ctx.now());
      return view(ctx, ticket(ctx, a.id));
    },
  },
  {
    name: 'support_list_tickets',
    description: 'List tickets (open and pending by default), most urgent first, with SLA state.',
    inputSchema: obj({ status: enumOf([...TICKET_STATES, 'all'], 'filter (default open+pending)') }),
    run(ctx, a) {
      const rows = !a.status ? ctx.db.prepare("SELECT * FROM support_tickets WHERE status IN ('open','pending')").all()
        : a.status === 'all' ? ctx.db.prepare('SELECT * FROM support_tickets').all()
          : ctx.db.prepare('SELECT * FROM support_tickets WHERE status = ?').all(a.status);
      return plainAll(rows).sort((x, y) => PRIORITIES.indexOf(y.priority) - PRIORITIES.indexOf(x.priority) || x.created_at - y.created_at).map((t) => view(ctx, t));
    },
  },
  {
    name: 'support_get_ticket',
    description: 'Show one ticket with notes, drafted replies and SLA state.',
    inputSchema: obj({ id: num('ticket id') }, ['id']),
    run(ctx, a) {
      const t = view(ctx, ticket(ctx, a.id));
      t.notes = plainAll(ctx.db.prepare('SELECT at, author, kind, text FROM support_notes WHERE ticket_id = ? ORDER BY id').all(a.id));
      t.drafts = plainAll(ctx.db.prepare('SELECT id, kind, status, text FROM outbox WHERE ref = ? ORDER BY id').all(`ticket:${a.id}`));
      return t;
    },
  },
  {
    name: 'support_add_note',
    description: 'Add an internal note to a ticket (never sent to the customer).',
    inputSchema: obj({ id: num('ticket id'), text: str('note') }, ['id', 'text']),
    run(ctx, a) { ticket(ctx, a.id); note(ctx, a.id, 'internal', clip(a.text, 2000), owner(ctx)); logAction(ctx.db, owner(ctx), 'support_add_note', { id: a.id }, ctx.now()); return { id: a.id, noted: true }; },
  },
  {
    name: 'support_draft_reply',
    description: 'Draft a reply to the customer into the approval queue: a DM draft by default, or a public reply under their X post when public is true and the ticket has an X post id. Marks the ticket pending. Nothing is sent until queue_approve.',
    inputSchema: obj({ id: num('ticket id'), text: str('reply text'), public: bool('reply publicly under their X post (default false)') }, ['id', 'text']),
    run(ctx, a) {
      const t = ticket(ctx, a.id);
      if (t.status === 'closed') throw new Error(`ticket #${a.id} is closed`);
      let draft;
      if (a.public) {
        if (!t.external_id) throw new Error('this ticket has no X post id to reply under; use a DM draft (public: false)');
        draft = queueDraft(ctx, { service: 'support', kind: 'reply', text: a.text.startsWith('@') ? a.text : `@${t.customer} ${a.text}`, inReplyTo: t.external_id, ref: `ticket:${t.id}` }, owner(ctx));
      } else {
        draft = queueDraft(ctx, { service: 'support', kind: 'dm', to: t.customer, text: a.text, ref: `ticket:${t.id}` }, owner(ctx));
      }
      note(ctx, t.id, 'draft', `queued #${draft.queued}`, owner(ctx));
      if (t.status === 'open') ctx.db.prepare("UPDATE support_tickets SET status = 'pending', updated_at = ? WHERE id = ?").run(ctx.now(), t.id);
      return { ticket: t.id, draft };
    },
  },
  {
    name: 'support_set_status',
    description: 'Set a ticket status: open, pending (waiting on customer), resolved, closed. Closing cancels any unsent outbox drafts for that ticket.',
    inputSchema: obj({ id: num('ticket id'), status: enumOf(TICKET_STATES, 'new status') }, ['id', 'status']),
    run(ctx, a) { return setStatus(ctx, a.id, a.status, owner(ctx)); },
  },
  {
    name: 'support_configure_sla',
    description: 'Set SLA targets in hours per priority: first response and resolution.',
    inputSchema: obj({ priority: enumOf(PRIORITIES, 'which priority'), first_response_hours: num('hours to first response'), resolution_hours: num('hours to resolution') }, ['priority', 'first_response_hours', 'resolution_hours']),
    run(ctx, a) {
      if (!(a.first_response_hours > 0 && a.resolution_hours >= a.first_response_hours)) throw new Error('need first_response_hours > 0 and resolution_hours >= first_response_hours');
      const s = { ...slaHours(ctx), [a.priority]: [a.first_response_hours, a.resolution_hours] };
      setSetting(ctx.db, 'support_sla', JSON.stringify(s));
      logAction(ctx.db, owner(ctx), 'support_configure_sla', { priority: a.priority }, ctx.now());
      return s;
    },
  },
  {
    name: 'support_sla_report',
    description: 'SLA report: breached and at-risk tickets now, plus met/missed counts for closed tickets.',
    inputSchema: obj({}),
    run(ctx) {
      const all = plainAll(ctx.db.prepare('SELECT * FROM support_tickets').all()).map((t) => ({ t, s: slaState(ctx, t) }));
      const live = all.filter(({ t }) => ['open', 'pending'].includes(t.status));
      const pick = (state) => live.filter(({ s }) => s.firstResponse.state === state || s.resolution.state === state).map(({ t, s }) => ({ id: t.id, customer: t.customer, priority: t.priority, subject: t.subject, sla: s }));
      const doneT = all.filter(({ t }) => ['resolved', 'closed'].includes(t.status));
      return {
        targetsHours: slaHours(ctx),
        breached: pick('breached'),
        atRisk: pick('at_risk'),
        closed: { total: doneT.length, resolutionMet: doneT.filter(({ s }) => s.resolution.state === 'met').length, firstResponseMissed: doneT.filter(({ s }) => ['missed', 'breached'].includes(s.firstResponse.state)).length },
      };
    },
  },
];

// When a support reply leaves the queue (DM approved for sending, or reply posted), stamp first response.
function onQueueApproved(ctx, item) {
  const m = /^ticket:(\d+)$/.exec(item.ref || '');
  if (!m) return;
  ctx.db.prepare('UPDATE support_tickets SET first_response_at = COALESCE(first_response_at, ?), updated_at = ? WHERE id = ?').run(ctx.now(), ctx.now(), Number(m[1]));
  logAction(ctx.db, 'support', 'support_first_response', { id: Number(m[1]), queueId: item.id }, ctx.now());
}

export default { name: 'support', schema, commands, onQueueApproved, instructions: 'support: draft replies in the owner voice; never promise refunds or fixes the owner has not agreed to.' };
