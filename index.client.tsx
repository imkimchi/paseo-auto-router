import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AutoRouterComposer } from "./client/auto-router-composer";
import { AutoRouterPill } from "./client/auto-router-pill";
import { autoRouterSwitchRpc, tierIdSchema, type EffortId, type TierId } from "./shared/contracts";

const TIER_ALIASES: Record<string, TierId> = {
  casual: "casual",
  sonnet: "casual",
  chat: "casual",
  worker: "worker",
  fast: "worker",
  deepseek: "worker",
  orchestrator: "orchestrator",
  orch: "orchestrator",
  neon: "orchestrator",
  review: "review",
  opus: "review",
  debug: "review",
  design: "design",
  fable: "design",
  ui: "design",
};

const EFFORT_ALIASES: Record<string, EffortId> = {
  low: "low",
  med: "medium",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "xhigh",
};

export default function contribute(client: PluginClientContext) {
  const stopComposer = client.addComposerItem({
    id: "auto-router-toggle",
    Component: AutoRouterComposer,
  });

  const stopPill = client.addComposerPillItem({
    id: "auto-router-pill",
    title: "Auto router",
    Component: AutoRouterPill,
  });

  const stopSlash = client.addSlashCommand({
    name: "route",
    description: "Switch current chat in-place to an Auto Router tier (casual, worker, neon, opus, design) with quota fallback.",
    argumentHint: "<casual|worker|neon|opus|design> [low|medium|high|xhigh]",
    context: "agent",
    async onSubmit({ agent, args, rpc }) {
      const tokens = args
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      const rawTier = tokens[0] ?? "orchestrator";
      const tier = TIER_ALIASES[rawTier] ?? (tierIdSchema.safeParse(rawTier).success ? (rawTier as TierId) : "orchestrator");
      const effort = tokens[1] ? EFFORT_ALIASES[tokens[1]] : undefined;
      await rpc(autoRouterSwitchRpc, { agentId: agent.id, tier, effort });
    },
  });

  return () => {
    stopSlash();
    stopPill();
    stopComposer();
  };
}
