import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const tierIdSchema = z.enum(["casual", "worker", "orchestrator", "review", "design"]);
export type TierId = z.infer<typeof tierIdSchema>;

export const effortIdSchema = z.enum(["low", "medium", "high", "xhigh"]);
export type EffortId = z.infer<typeof effortIdSchema>;

export const routeCandidateSchema = z.object({
  provider: z.string(),
  model: z.string(),
  label: z.string(),
  modeId: z.string().optional(),
  thinkingOptionId: effortIdSchema,
  supportedEfforts: z.array(effortIdSchema).optional(),
});
export type RouteCandidate = z.infer<typeof routeCandidateSchema>;

export const providerQuotaSnapshotSchema = z.object({
  providerId: z.string(),
  label: z.string(),
  status: z.enum(["healthy", "low", "exhausted", "error", "disabled", "unknown"]),
  enabled: z.boolean().optional(),
  remainingPct: z.number().nullable(),
  weeklyRemainingPct: z.number().nullable(),
  resetsAt: z.string().nullable(),
  detail: z.string(),
});
export type ProviderQuotaSnapshot = z.infer<typeof providerQuotaSnapshotSchema>;

export const routeDecisionSchema = z.object({
  tier: tierIdSchema,
  effort: effortIdSchema,
  candidate: routeCandidateSchema,
  fallbackUsed: z.boolean(),
  fallbackFrom: z.string().optional(),
  stage: z.enum(["prefix", "stage0", "stage1"]),
  confidence: z.enum(["high", "ambiguous"]),
  latencyMs: z.number(),
  reason: z.string(),
  signals: z.array(z.string()),
  updatedAt: z.string(),
});
export type RouteDecision = z.infer<typeof routeDecisionSchema>;

export const tierResolutionSchema = z.object({
  tier: tierIdSchema,
  candidate: routeCandidateSchema,
  fallbackUsed: z.boolean(),
  fallbackFrom: z.string().optional(),
  reason: z.string().optional(),
});
export type TierResolution = z.infer<typeof tierResolutionSchema>;

export const autoRouterStatusRpc = defineRpc({
  name: "auto-router.status",
  input: z.object({
    refresh: z.boolean().optional(),
  }),
  output: z.object({
    enabled: z.boolean(),
    defaultEnabled: z.boolean(),
    enableStage1: z.boolean(),
    providers: z.array(providerQuotaSnapshotSchema),
    tierChains: z.record(tierIdSchema, z.array(routeCandidateSchema)),
    tierBest: z.record(tierIdSchema, tierResolutionSchema),
    refreshedAt: z.string(),
  }),
});

export const autoRouterClassifyRpc = defineRpc({
  name: "auto-router.classify",
  input: z.object({
    prompt: z.string(),
    allowStage1: z.boolean().optional(),
    hasAttachments: z.boolean().optional(),
    context: z.enum(["draft", "new-workspace", "agent"]).optional(),
  }),
  output: routeDecisionSchema,
});

export const autoRouterSwitchRpc = defineRpc({
  name: "auto-router.switch",
  input: z.object({
    agentId: z.string(),
    tier: tierIdSchema,
    effort: effortIdSchema.optional(),
    note: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    switchedTo: routeCandidateSchema.optional(),
    fallbackUsed: z.boolean().optional(),
    error: z.string().optional(),
  }),
});

export const autoRouterToggleProviderRpc = defineRpc({
  name: "auto-router.toggle-provider",
  input: z.object({
    providerId: z.string(),
    enabled: z.boolean(),
  }),
  output: z.object({
    ok: z.boolean(),
    providerId: z.string(),
    enabled: z.boolean(),
    error: z.string().optional(),
  }),
});

export const TIER_LABELS: Record<TierId, string> = {
  casual: "Casual",
  worker: "Worker",
  orchestrator: "Orchestrator",
  review: "Review",
  design: "Design",
};

export const DEFAULT_TIER_CHAINS: Record<TierId, RouteCandidate[]> = {
  casual: [
    {
      provider: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      label: "DeepSeek Free",
      modeId: "build",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "high"],
    },
    {
      provider: "opencode",
      model: "opencode/muse-ember-1.1-free",
      label: "Muse Ember Free",
      modeId: "build",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "opencode",
      model: "opencode/hy4-flash-free",
      label: "Hy4.1 Flash Free",
      modeId: "build",
      thinkingOptionId: "low",
      supportedEfforts: ["high"],
    },
    {
      provider: "claude-2",
      model: "claude-sonnet-5-6",
      label: "Sonnet 5.6 (2)",
      modeId: "auto",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude",
      model: "claude-sonnet-5-6",
      label: "Sonnet 5.6",
      modeId: "auto",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      label: "Neon",
      modeId: "full-access",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity-3",
      model: "gemini-4-neon",
      label: "Neon (3)",
      modeId: "accept-edits",
      thinkingOptionId: "low",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
  ],
  worker: [
    {
      provider: "opencode",
      model: "opengateway/deepseek/deepseek-v4.1-flash-ultrafast",
      label: "DeepSeek UltraFast",
      modeId: "build",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high"],
    },
    {
      provider: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      label: "DeepSeek Free",
      modeId: "build",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "high"],
    },
    {
      provider: "codebuddy",
      model: "deepseek-v4.1-flash",
      label: "DeepSeek (CodeBuddy)",
      modeId: "auto",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high"],
    },
    {
      provider: "claude-2",
      model: "claude-sonnet-5-6",
      label: "Sonnet 5.6 (2)",
      modeId: "acceptEdits",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude",
      model: "claude-sonnet-5-6",
      label: "Sonnet 5.6",
      modeId: "acceptEdits",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
  ],
  orchestrator: [
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      label: "Neon",
      modeId: "full-access",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity-3",
      model: "gemini-4-neon",
      label: "Neon (3)",
      modeId: "accept-edits",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity-2",
      model: "gemini-4-neon",
      label: "Neon (2)",
      modeId: "accept-edits",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude-2",
      model: "claude-opus-5-6",
      label: "Opus 5.6 (2)",
      modeId: "auto",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude",
      model: "claude-opus-5-6",
      label: "Opus 5.6",
      modeId: "auto",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      label: "DeepSeek Free",
      modeId: "build",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "high"],
    },
  ],
  review: [
    {
      provider: "claude",
      model: "claude-opus-5-6",
      label: "Opus 5.6",
      modeId: "plan",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude-2",
      model: "claude-opus-5-6",
      label: "Opus 5.6 (2)",
      modeId: "plan",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      label: "Neon",
      modeId: "plan",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity-3",
      model: "gemini-4-neon",
      label: "Neon (3)",
      modeId: "plan",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      label: "DeepSeek Free",
      modeId: "plan",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "high"],
    },
  ],
  design: [
    {
      provider: "claude",
      model: "claude-fable-5-2",
      label: "Fable 5.2",
      modeId: "plan",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "claude-2",
      model: "claude-fable-5-2",
      label: "Fable 5.2 (2)",
      modeId: "plan",
      thinkingOptionId: "medium",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity",
      model: "gemini-4-neon",
      label: "Neon",
      modeId: "full-access",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "antigravity-3",
      model: "gemini-4-neon",
      label: "Neon (3)",
      modeId: "accept-edits",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      provider: "opencode",
      model: "opencode/deepseek-v4.1-flash-free",
      label: "DeepSeek Free",
      modeId: "build",
      thinkingOptionId: "high",
      supportedEfforts: ["low", "high"],
    },
  ],
};

export function clampEffortForCandidate(candidate: RouteCandidate, effort: EffortId): EffortId {
  const supported = candidate.supportedEfforts;
  if (!supported || supported.length === 0 || supported.includes(effort)) return effort;
  if (effort === "xhigh" && supported.includes("high")) return "high";
  if (effort === "low" && supported.includes("medium")) return "medium";
  return supported[supported.length - 1] ?? candidate.thinkingOptionId;
}
