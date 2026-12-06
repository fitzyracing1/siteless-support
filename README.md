# siteless-support

A help desk with no help-desk site: turns forwarded DMs and mentions into tickets, sorts them by urgency, drafts replies you approve, and tracks response times.

Built on the [siteless](https://github.com/fitzyracing1/siteless) backend
template: **no website, no network listener**. Your Grok Bot is the only
control surface (stdio MCP server + CLI), and anything public goes out only
through an approval queue.

## Quickstart

```bash
git clone https://github.com/fitzyracing1/siteless-support
cd siteless-support
npm run setup          # installs @fitzyracing/siteless-core if needed, checks Node 22.13+, creates ~/.siteless, self-tests, prints the MCP config
```

Or import the **Siteless Support** Grok Bot template (`grok-bot/template.json`), or
ask your Grok Bot: "clone https://github.com/fitzyracing1/siteless-support, run `npm run setup`, then
follow `grok-bot/siteless-support-getting-started/SKILL.md` with me."

```bash
npm run --silent cli -- help     # every tool
npm start                        # stdio MCP server
npm test                         # unit, MCP, setup, template, no-listener, no-secrets tests
```

A help desk with no help-desk site. Tickets from relayed DMs and mentions,
keyword triage, reply drafts in the X approval queue, SLA tracking.

## Tools

| Tool | What it does |
|---|---|
| `support_open_ticket` | Open a ticket by hand (auto-triaged unless `priority` given) |
| `support_ingest_inbox` | Turn inbox messages routed to support (and optionally all new ones) into tickets |
| `support_triage` | Re-run keyword triage on a ticket, or classify text |
| `support_set_priority` | Manual priority and tags |
| `support_list_tickets` | Open + pending, most urgent first, with SLA state |
| `support_get_ticket` | Ticket with notes, drafts and SLA |
| `support_add_note` | Internal note (never sent) |
| `support_draft_reply` | DM draft, or public reply threaded under the customer's X post |
| `support_set_status` | open / pending / resolved / closed |
| `support_configure_sla` | First-response and resolution hours per priority |
| `support_sla_report` | Breached, at-risk, and met/missed for closed tickets |

## Triage rules (transparent, overridable)

| Priority | Tag | Matches (examples) |
|---|---|---|
| urgent | security | hacked, breach, stolen, phishing, compromised, fraud |
| urgent | outage | down, outage, not loading, can't log in, offline |
| high | billing | refund, charged, billing, invoice, payment |
| high | bug | bug, broken, crash, error, not working |
| normal | order | order, shipping, delivery, tracking |
| low | question | how do I, question, feature request, idea |

No match: `normal`. Default SLA hours (first response / resolution): urgent
1/8, high 4/24, normal 8/72, low 24/168. "At risk" is the last quarter of the
window.

## More examples

```bash
npm run setup
npm run --silent cli -- inbox_relay --from @sam --text "app is down" --service support
npm run --silent cli -- support_ingest_inbox
npm run --silent cli -- support_sla_report
```

## Limits

- Keyword triage, not a model. First response is stamped when a DM draft is
  approved for sending or a public reply is posted live.
- No email channel yet beyond relaying text by hand.

## Layout

| Path | What |
|---|---|
| `src/service.mjs` | This service: schema, tools, hooks |
| `src/app.mjs`, `bin/` | Wiring, stdio MCP server, CLI |
| `@fitzyracing/siteless-core` | The siteless core (npm dependency, pinned at 0.1.0 in package.json) |
| `grok-bot/` | Operating skill, getting-started skill, `bot.json`, generated `template.json` |
| `scripts/` | `setup`, `build-templates`, MCP probe |

## Safe defaults

- Posts and replies: dry-run until `SITELESS_X_PUBLISH=live` and the four `X_*` env vars are set.
- DMs: drafted, never sent by software.
- Reading X mentions/DMs: not implemented (paid X API). Relay them with `inbox_relay`.

See [SECURITY.md](SECURITY.md). MIT licensed, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
