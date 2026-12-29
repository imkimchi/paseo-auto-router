import type { PaseoApi } from "@getpaseo/client";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { classifyStage0 } from "./shared/classifier";
import {
  autoRouterClassifyRpc,
  autoRouterStatusRpc,
  autoRouterSwitchRpc,
  autoRouterToggleProviderRpc,
  TIER_LABELS,
  tierIdSchema,
  type EffortId,
  type RouteCandidate,
  type RouteDecision,
  type TierId,
  type TierResolution,
} from "./shared/contracts";
import { loadAutoRouterConfig } from "./server/config";
import { classifyStage1 } from "./server/decider";
import {
  ensureFreshQuota,
  getQuotaRefreshedAtIso,
  getQuotaSnapshots,
  isCandidateUnavailable,
  isRuntimeSubscriptionError,
  markProviderRuntimeError,
  refreshQuotaCache,
  resolveCandidateForTier,
  setProviderEnabled,
} from "./server/quota";
import { switchAgentToCandidate } from "./server/switcher";

const ALL_TIERS: TierId[] = ["casual", "worker", "orchestrator", "review", "design"];

function parseProviderModel(providerValue: string, modelValue?: string): { provider: string; model: string } {
  if (modelValue) return { provider: providerValue, model: modelValue };
  const slash = providerValue.indexOf("/");
  if (slash > 0 && slash < providerValue.length - 1) {
    return { provider: providerValue.slice(0, slash), model: providerValue.slice(slash + 1) };
  }
  return { provider: providerValue, model: "" };
}

function defaultEffortForTier(tier: TierId): EffortId {
  switch (tier) {
    case "casual":
      return "low";
    case "worker":
      return "medium";
    case "orchestrator":
      return "high";
    case "review":
      return "medium";
    case "design":
      return "medium";
  }
}

function findTierForSelection(
  provider: string,
  model: string,
  chains: Record<TierId, RouteCandidate[]>,
): TierId | null {
  for (const tier of ALL_TIERS) {
    for (const c of chains[tier]) {
      if (c.provider === provider && (!model || c.model === model)) {
        return tier;
      }
    }
  }
  return null;
}

export default function contribute(server: PluginServerContext) {
  let stopped = false;
  let lastPaseo: PaseoApi | null = null;

  // Warm quota cache immediately on startup (non-blocking)
  void refreshQuotaCache(null);

  const refreshTimer = setInterval(() => {
    if (stopped) return;
    void refreshQuotaCache(lastPaseo);
  }, 90_000);
  refreshTimer.unref?.();

  server.handle(autoRouterStatusRpc, async ({ refresh }) => {
    const cfg = await loadAutoRouterConfig();
    await ensureFreshQuota(lastPaseo, Boolean(refresh));
    const tierBest = {} as Record<TierId, TierResolution>;
    for (const tier of ALL_TIERS) {
      tierBest[tier] = resolveCandidateForTier(tier, defaultEffortForTier(tier), cfg.tiers);
    }
    return {
      enabled: cfg.enabled,
      defaultEnabled: cfg.defaultEnabled,
      enableStage1: cfg.enableStage1Decider,
      providers: getQuotaSnapshots(),
      tierChains: cfg.tiers,
      tierBest,
      refreshedAt: getQuotaRefreshedAtIso(),
    };
  });

  server.handle(autoRouterClassifyRpc, async ({ prompt, allowStage1, hasAttachments, context }): Promise<RouteDecision> => {
    const started = Date.now();
    const cfg = await loadAutoRouterConfig();
    await ensureFreshQuota(lastPaseo, false);

    const stage0 = classifyStage0({ prompt, hasAttachments, context });
    let tier: TierId = stage0.tier;
    let effort: EffortId = stage0.effort;
    let stage: RouteDecision["stage"] = stage0.stage;
    let confidence: RouteDecision["confidence"] = stage0.confidence;
    let reason = stage0.reason;
    const signals = [...stage0.signals];

    if (
      stage0.stage === "stage0" &&
      stage0.confidence === "ambiguous" &&
      allowStage1 !== false &&
      cfg.enableStage1Decider
    ) {
      const stage1 = await classifyStage1(prompt, cfg);
      if (stage1) {
        tier = stage1.tier;
        effort = stage1.effort;
        stage = "stage1";
        confidence = "high";
        reason = stage1.reason;
        signals.push(`stage1:${stage1.latencyMs}ms`);
      }
    }

    const resolved = resolveCandidateForTier(tier, effort, cfg.tiers);
    const totalLatencyMs = Math.max(stage0.latencyMs, Date.now() - started);

    const finalReason = resolved.fallbackUsed
      ? `${reason} · fallback from ${resolved.fallbackFrom ?? "primary"} (${resolved.reason ?? "quota"})`
      : reason;

    return {
      tier,
      effort: resolved.candidate.thinkingOptionId,
      candidate: resolved.candidate,
      fallbackUsed: resolved.fallbackUsed,
      fallbackFrom: resolved.fallbackFrom,
      stage,
      confidence,
      latencyMs: Number(totalLatencyMs.toFixed(1)),
      reason: finalReason,
      signals,
      updatedAt: new Date().toISOString(),
    };
  });

  server.handle(autoRouterSwitchRpc, async ({ agentId, tier, effort, note }) => {
    try {
      const cfg = await loadAutoRouterConfig();
      await ensureFreshQuota(lastPaseo, false);
      const targetEffort = effort ?? defaultEffortForTier(tier);
      const resolved = resolveCandidateForTier(tier, targetEffort, cfg.tiers);
      const candidate = resolved.candidate;

      const text =
        note?.trim() ||
        `[Auto Router 전환: ${TIER_LABELS[tier]} → ${candidate.label} (${candidate.thinkingOptionId})] 이전 대화 맥락과 작업공간 상태를 그대로 유지하고 이어서 진행할 준비가 됐으면 간단히 확인만 해줘.`;

      await switchAgentToCandidate({ agentId, candidate, text });

      if (lastPaseo) {
        await lastPaseo.agents
          .ref(agentId)
          .setMetadata({
            "auto-router": {
              enabled: true,
              tier,
              effort: candidate.thinkingOptionId,
              provider: candidate.provider,
              model: candidate.model,
              label: candidate.label,
              stage: "manual-escalate",
              fallbackUsed: resolved.fallbackUsed,
              fallbackFrom: resolved.fallbackFrom ?? null,
              reason: `Switched in-place to ${TIER_LABELS[tier]} (${candidate.label} · ${candidate.thinkingOptionId})`,
              switchedAt: new Date().toISOString(),
            },
          })
          .catch(() => undefined);
      }

      console.log(
        `[auto-router] switched agent ${agentId} in-place -> ${tier} (${candidate.provider}/${candidate.model} · ${candidate.thinkingOptionId})`,
      );
      return { ok: true, switchedTo: candidate, fallbackUsed: resolved.fallbackUsed };
    } catch (err) {
      const msg = String(err).slice(0, 240);
      console.error(`[auto-router] switch failed for ${agentId}:`, msg);
      return { ok: false, error: msg };
    }
  });

  server.handle(autoRouterToggleProviderRpc, async ({ providerId, enabled }) => {
    const res = await setProviderEnabled(providerId, enabled, lastPaseo);
    if (res.ok) {
      console.log(`[auto-router] toggled provider ${providerId} -> ${enabled ? "ON" : "OFF"}`);
    } else {
      console.error(`[auto-router] toggle provider ${providerId} failed:`, res.error);
    }
    return res;
  });

  server.addHook("agent.create.before", async ({ request }, context) => {
    lastPaseo = context.paseo;
    try {
      const cfg = await loadAutoRouterConfig();
      if (!cfg.enabled) return;

      await ensureFreshQuota(context.paseo, false);

      const meta = (request.metadata ?? {}) as Record<string, unknown>;
      // Do not interfere with provider-fallback handoff subagents
      const pfMeta = meta["provider-fallback"] as Record<string, unknown> | undefined;
      if (pfMeta?.handoff === true) return;

      const arMeta = meta["auto-router"] as Record<string, unknown> | undefined;
      const selection = parseProviderModel(request.config.provider, request.config.model);

      // Case 1: Draft was auto-routed — re-validate candidate against fresh quota right before creation
      if (arMeta && arMeta.enabled === true) {
        const parsedTier = tierIdSchema.safeParse(arMeta.tier);
        if (parsedTier.success) {
          const tier = parsedTier.data;
          const desiredEffort = (typeof arMeta.effort === "string"
            ? arMeta.effort
            : request.config.thinkingOptionId ?? defaultEffortForTier(tier)) as EffortId;

          const currentCandidate: RouteCandidate = {
            provider: selection.provider,
            model: selection.model,
            label: typeof arMeta.label === "string" ? arMeta.label : selection.model,
            modeId: request.config.modeId,
            thinkingOptionId: desiredEffort,
          };
          const unavailableReason = isCandidateUnavailable(currentCandidate);
          if (!unavailableReason) {
            return; // Chosen candidate is healthy — zero mutation needed
          }

          const resolved = resolveCandidateForTier(tier, desiredEffort, cfg.tiers);
          const candidate = resolved.candidate;
          if (candidate.provider === selection.provider && candidate.model === selection.model) {
            return;
          }

          console.log(
            `[auto-router] create.before quota reroute (${tier}): ${selection.provider}/${selection.model} -> ${candidate.provider}/${candidate.model} (${unavailableReason})`,
          );

          const nextMetadata: Record<string, JsonValue> = {
            ...(request.metadata ?? {}),
            "auto-router": {
              enabled: true,
              tier,
              effort: candidate.thinkingOptionId,
              provider: candidate.provider,
              model: candidate.model,
              label: candidate.label,
              stage: typeof arMeta.stage === "string" ? arMeta.stage : "stage0",
              fallbackUsed: true,
              fallbackFrom: currentCandidate.label,
              reason: `Pre-create quota reroute (${unavailableReason})`,
              updatedAt: new Date().toISOString(),
            },
          };

          return {
            ...request,
            config: {
              ...request.config,
              provider: candidate.provider,
              model: candidate.model,
              modeId: candidate.modeId ?? request.config.modeId,
              thinkingOptionId: candidate.thinkingOptionId,
              providerOptions: undefined,
              featureValues: undefined,
            },
            metadata: nextMetadata,
          };
        }
      }

      // Case 2: Non-auto-routed creation hitting a known exhausted/errored provider in our tier chains
      const matchedTier = findTierForSelection(selection.provider, selection.model, cfg.tiers);
      if (!matchedTier) return;
      const unavailableReason = isCandidateUnavailable({
        provider: selection.provider,
        model: selection.model,
        label: selection.model,
        thinkingOptionId: (request.config.thinkingOptionId as EffortId) ?? defaultEffortForTier(matchedTier),
      });
      if (!unavailableReason) return;

      const effort = (["low", "medium", "high", "xhigh"].includes(String(request.config.thinkingOptionId))
        ? request.config.thinkingOptionId
        : defaultEffortForTier(matchedTier)) as EffortId;
      const resolved = resolveCandidateForTier(matchedTier, effort, cfg.tiers);
      const candidate = resolved.candidate;
      if (candidate.provider === selection.provider && candidate.model === selection.model) return;

      console.log(
        `[auto-router] create.before safety quota reroute: ${selection.provider}/${selection.model} -> ${candidate.provider}/${candidate.model} (${unavailableReason})`,
      );

      return {
        ...request,
        config: {
          ...request.config,
          provider: candidate.provider,
          model: candidate.model,
          modeId: candidate.modeId ?? request.config.modeId,
          thinkingOptionId: candidate.thinkingOptionId,
          providerOptions: undefined,
          featureValues: undefined,
        },
        metadata: {
          ...(request.metadata ?? {}),
          "auto-router": {
            enabled: false,
            tier: matchedTier,
            effort: candidate.thinkingOptionId,
            provider: candidate.provider,
            model: candidate.model,
            label: candidate.label,
            stage: "quota-guard",
            fallbackUsed: true,
            fallbackFrom: `${selection.provider}/${selection.model}`,
            reason: `Quota guard (${unavailableReason})`,
            updatedAt: new Date().toISOString(),
          },
        },
      };
    } catch (err) {
      console.error("[auto-router] create.before failed:", err);
      return;
    }
  });

  server.addHook("agent.turn.after", async (event) => {
    if (event.outcome.kind !== "failed") return;
    const errText = [event.outcome.error?.code ?? "", event.outcome.error?.message ?? ""].filter(Boolean).join(": ");
    if (!errText || !isRuntimeSubscriptionError(errText)) return;
    const { provider } = parseProviderModel(event.agent.provider);
    if (!provider) return;
    markProviderRuntimeError(provider, errText);
    console.log(`[auto-router] marked provider ${provider} unavailable from turn failure: ${errText.slice(0, 140)}`);
  });

  return () => {
    stopped = true;
    clearInterval(refreshTimer);
  };
}
