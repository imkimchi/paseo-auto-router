import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { effortIdSchema, tierIdSchema, type EffortId, type TierId } from "../shared/contracts";
import type { AutoRouterConfig } from "./config";

const openCodeSchema = z.object({
  providers: z.object({
    opengateway: z.object({
      settings: z.object({
        baseURL: z.string(),
        apiKey: z.string(),
      }),
    }),
  }),
});

const deciderResponseSchema = z.object({
  t: tierIdSchema,
  e: effortIdSchema,
  r: z.string().max(120).optional(),
});

export interface Stage1Result {
  tier: TierId;
  effort: EffortId;
  reason: string;
  latencyMs: number;
}

interface CacheEntry {
  at: number;
  result: Stage1Result;
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 64;
const cache = new Map<string, CacheEntry>();

let cachedCreds: { at: number; baseURL: string; apiKey: string } | null = null;

async function resolveKey(value: string): Promise<string> {
  const m = /^\{(file|env):(.+)\}$/.exec(value);
  if (!m) return value;
  if (m[1] === "env") return process.env[m[2]] ?? "";
  return (await readFile(m[2].replace(/^~(?=\/)/, os.homedir()), "utf8")).trim();
}

async function loadOpenGatewayCreds(): Promise<{ baseURL: string; apiKey: string } | null> {
  if (cachedCreds && Date.now() - cachedCreds.at < 5 * 60_000) {
    return { baseURL: cachedCreds.baseURL, apiKey: cachedCreds.apiKey };
  }
  try {
    const file = path.join(os.homedir(), ".config", "opencode", "opencode.json");
    const parsed = openCodeSchema.parse(JSON.parse(await readFile(file, "utf8")));
    const apiKey = await resolveKey(parsed.providers.opengateway.settings.apiKey);
    if (!apiKey) return null;
    const baseURL = parsed.providers.opengateway.settings.baseURL.replace(/\/+$/, "");
    cachedCreds = { at: Date.now(), baseURL, apiKey };
    return { baseURL, apiKey };
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT = [
  "Classify a user prompt into the best tier and reasoning effort. Output ONLY one compact JSON object:",
  '{"t":"casual|worker|orchestrator|review|design","e":"low|medium|high","r":"<=5 words"}',
  "Tiers:",
  "- casual: everyday chat, general Q&A, explanations, translation, writing, brainstorming (e=low; medium if analytical)",
  "- worker: focused single-file code edit, script, regex, SQL, unit test, quick bug fix (e=medium)",
  "- orchestrator: multi-step engineering, backend/payment/system architecture, repo refactor, research+build, autonomous execution (e=high)",
  "- review: code review, security audit, root-cause/hard debugging, race condition (e=medium or high)",
  "- design: ONLY visual UI/UX design, layout, CSS/styling, typography, color palette, landing page aesthetics (NOT backend/system architecture) (e=medium)",
].join("\n");

function cacheKey(prompt: string): string {
  return prompt.trim().replace(/\s+/g, " ").slice(0, 400).toLowerCase();
}

function parseJsonLoose(text: string): z.infer<typeof deciderResponseSchema> | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    const res = deciderResponseSchema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    return null;
  }
}

export async function classifyStage1(prompt: string, cfg: AutoRouterConfig): Promise<Stage1Result | null> {
  if (!cfg.enableStage1Decider) return null;
  const trimmed = prompt.trim();
  if (trimmed.length < 10) return null;

  const key = cacheKey(trimmed);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return { ...hit.result, latencyMs: 0.2 };
  }

  const creds = await loadOpenGatewayCreds();
  if (!creds) return null;

  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.stage1TimeoutMs);

  try {
    const response = await fetch(`${creds.baseURL}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${creds.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.stage1Model,
        temperature: 0,
        max_tokens: 64,
        reasoning_effort: "none",
        reasoning: { effort: "none" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: trimmed.slice(0, 1200) },
        ],
      }),
      signal: controller.signal,
    });

    if (!response.ok) return null;
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = body.choices?.[0]?.message?.content ?? "";
    const parsed = parseJsonLoose(content);
    if (!parsed) return null;

    const result: Stage1Result = {
      tier: parsed.t,
      effort: parsed.e,
      reason: `Stage 1 (${parsed.r ?? `${parsed.t} · ${parsed.e}`})`,
      latencyMs: Math.max(1, Date.now() - started),
    };

    cache.set(key, { at: Date.now(), result });
    if (cache.size > CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    return result;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
