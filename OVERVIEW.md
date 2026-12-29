# Auto router

Routes new chats automatically to the right model, reasoning effort, and healthy provider account without manual model selection.

## How it works

While you type in a new chat or New workspace composer, Auto router runs a two-stage cascade:

1. Stage 0 (under 1 ms, local): a 15-dimension multilingual rule scorer classifies clear casual questions, focused coding tasks, heavy orchestration, code review/debugging, and UI/design requests, plus explicit prefix overrides (`/sonnet`, `/neon`, `/opus`, `/worker`, `/design`, `/low`, `/med`, `/high`, `/xhigh`).
2. Stage 1 (borderline prompts only): when Stage 0 confidence is ambiguous, the daemon calls a fast OpenGateway classifier (1.2 s timeout, cached, fails open to Stage 0) to refine the tier and effort before you press Enter.
3. Live quota filtering: before applying the route and again in `agent.create.before`, the daemon checks live 5-hour/weekly usage windows, provider availability, and `provider-fallback` cooldowns so exhausted or verification-blocked accounts are bypassed automatically.
4. Sticky sessions: once a chat starts, the model and reasoning effort stay pinned to preserve server-side prompt caches. Use the composer pill popover to inspect live quotas or escalate in-place with one click.

## Setup

Install and enable the plugin on the daemon host. Optional overrides can be stored in `~/.paseo/auto-router.json`.

## Capabilities and limits

Reads local Paseo usage reports, `~/.paseo/provider-fallback-state.json`, and OpenGateway credentials in `~/.config/opencode/opencode.json` on the daemon host only. Never alters subagents spawned by another agent unless explicitly opted in.
