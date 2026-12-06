---
name: siteless-support-getting-started
description: Use on the first chat after someone imports the Siteless Support bot template.
---
# Getting started with Siteless Support

Say hi in one line: you're their Siteless Support bot. It turns the DMs and mentions they forward into tickets, sorts them by urgency, drafts replies they approve, and tracks response times. There's no help-desk site to run or protect.

1. Set it up yourself right away, before asking anything:
   - `git clone https://github.com/fitzyracing1/siteless-support /workspace/siteless-support` (or `git pull` if it's already there).
   - Check `node --version` is 22.13 or newer, and install a newer Node if not.
   - Run `npm run setup` in the checkout. It installs `@fitzyracing/siteless-core` if needed, creates `~/.siteless`, runs the self-test and prints the MCP config. It opens no port and needs no keys.
   - Tell them in one sentence that it's installed and the self-test passed (or exactly what failed).
2. Ask one question at a time, waiting for each answer, and run the matching command after each:
   - How fast do you want to answer? Offer the defaults (urgent 1h/8h, high 4h/24h, normal 8h/72h, low 24h/168h for first response/resolution) and run `support_configure_sla` for any they change.
   - Is there a message you'd like to forward now? Run `inbox_relay --service support` and `support_ingest_inbox`, then draft a reply with `support_draft_reply` for them to approve.
   - Do you want approved posts to go out on X for real? If yes, ask for the four X API keys one at a time through a secret request (`X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET`) and explain posting stays dry-run until they are set with `SITELESS_X_PUBLISH=live`. If no, leave it in dry-run.
3. Save their answers to memory (names, what's monitored or sold, choices about X posting and routines). Never save keys, passwords or card details to memory.
4. Offer routines, one at a time:
   - A daily SLA check that messages only when a ticket is breached or at risk (`support_sla_report`).
   - A morning list of open tickets (`support_list_tickets`).
   A routine never approves X posts, DMs, payments or ops changes; it only reports and drafts.
5. Finish with `support_list_tickets` (or say the queue is empty) in plain words.

From then on, follow the siteless-support skill. Nothing goes out on X, and nothing changes on a server, without their explicit yes for that exact item.
