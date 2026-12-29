# paseo-auto-router

Zero-picker automatic routing plugin for [Paseo](https://paseo.sh) (`>=0.22.3`). Type any prompt without manually selecting a model or reasoning effort — `auto-router` routes new chats to the optimal model, reasoning effort, and healthy provider account while keeping sessions sticky to preserve prompt caches.

## How it works

1. **Stage 0 — Local 15-Dimension Scorer (`< 1 ms`)**: Classifies clear everyday questions, focused coding tasks, multi-step orchestration, code reviews/debugging, and UI/design requests locally as you type (supports Korean & English, plus explicit 0 ms prefix overrides).
2. **Stage 1 — Fast Borderline Decider (`~140–330 ms`, cached `0.1 ms`)**: Only when Stage 0 confidence is ambiguous and you pause typing (`450 ms`), calls a fast OpenAI-compatible classifier (`reasoning: { effort: "none" }`, `1.2 s` timeout, fails open to Stage 0) to refine tier and effort before you press Enter.
3. **Live Quota-Aware Pre-Flight Fallback**: Checks Paseo's live 5-hour/weekly usage windows, provider availability, and `provider-fallback` cooldowns both in the draft composer and again in `agent.create.before`, bypassing exhausted or auth-blocked accounts before the first turn even starts.
4. **Prompt-Cache Safe Sticky Sessions**: Once a chat starts, the model and reasoning effort stay pinned to avoid invalidating server-side KV prompt caches. Click the composer pill above any running chat (or run `/route <tier> [effort]`) for 1-click in-place escalation.

## Default Routing Tiers

| Tier | Intent | Default Effort | Fallback Chain |
|---|---|---|---|
| `casual` | Everyday Q&A, general search, explanations, translation | `low` | `opencode` DeepSeek Free ($0) → `opencode` Muse Ember Free → `opencode` Hy4.1 Flash Free → `claude-2` Sonnet 5.6 → `antigravity` Neon |
| `worker` | Single-file edits, scripts, SQL, regex, unit tests | `medium` | `opencode` DeepSeek UltraFast → `opencode` DeepSeek Free → `codebuddy` DeepSeek → `claude-2` Sonnet 5.6 |
| `orchestrator` | Multi-step engineering, architecture, research + build | `high` | `antigravity` Neon → `antigravity-3` Neon → `antigravity-2` Neon → `claude-2` Opus 5.6 → `opencode` DeepSeek Free |
| `review` | Code review, security audit, root-cause debugging | `medium` / `high` | `claude` Opus 5.6 → `claude-2` Opus 5.6 → `antigravity` Neon → `opencode` DeepSeek Free |
| `design` | Visual UI/UX design, layout, styling, palettes | `medium` | `claude` Fable 5.2 → `claude-2` Fable 5.2 → `antigravity` Neon → `opencode` DeepSeek Free |

## Manual Overrides & Slash Commands

- **Composer toggle**: Turn `Auto` off on any draft, or simply pick another model manually — Auto automatically pauses for that draft.
- **0 ms prefix overrides** (at the start of a prompt):
  - Tier: `/sonnet`, `/casual`, `/worker`, `/fast`, `/neon`, `/orch`, `/opus`, `/review`, `/design`, `/fable`
  - Effort: `/low`, `/med`, `/high`, `/xhigh`
- **In-place switch on a running chat**: Click the `Auto` pill above the composer, or run `/route <casual|worker|neon|opus|design> [low|medium|high|xhigh]`.

## Install in Paseo

```bash
paseo plugin install github:imkimchi/paseo-auto-router
```

Or from a local clone:

```bash
git clone https://github.com/imkimchi/paseo-auto-router.git
cd paseo-auto-router
npm install
paseo plugin install /absolute/path/to/paseo-auto-router
```

## Optional Configuration (`~/.paseo/auto-router.json`)

```json
{
  "enabled": true,
  "defaultEnabled": true,
  "enableStage1Decider": true,
  "stage1TimeoutMs": 1200,
  "stage1Model": "deepseek/deepseek-v4.1-flash-ultrafast",
  "proactiveRemainingPct": 5
}
```

Stage 1 reads OpenGateway credentials from `~/.config/opencode/opencode.json` on the daemon host (if absent, Stage 0 runs standalone with zero external calls).

## License

MIT
