import { useComposer, useRpc, type PluginComposerItemProps } from "@getpaseo/plugin/client";
import { Toggle } from "@getpaseo/plugin/client/ui";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { classifyStage0 } from "../shared/classifier";
import {
  autoRouterClassifyRpc,
  autoRouterStatusRpc,
  clampEffortForCandidate,
  DEFAULT_TIER_CHAINS,
  type EffortId,
  type ProviderQuotaSnapshot,
  type RouteCandidate,
  type TierId,
} from "../shared/contracts";

interface AutoRouterMeta {
  enabled?: boolean;
  manualOverride?: boolean;
  tier?: TierId;
  effort?: EffortId;
  provider?: string;
  model?: string;
  label?: string;
  stage?: string;
  fallbackUsed?: boolean;
  fallbackFrom?: string | null;
  reason?: string;
  latencyMs?: number;
  updatedAt?: string;
}

// Per-composer serialized apply & deduplication keyed by context+prompt signature.
const globalInFlight = new Map<string, number>();

function readMeta(raw: Readonly<Record<string, JsonValue>>): AutoRouterMeta | null {
  const entry = raw["auto-router"];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  return entry as unknown as AutoRouterMeta;
}

function resolveCandidateClientSide(
  tier: TierId,
  effort: EffortId,
  chains: Record<TierId, RouteCandidate[]>,
  providers: readonly ProviderQuotaSnapshot[],
): { candidate: RouteCandidate; fallbackUsed: boolean; fallbackFrom?: string; reason?: string } {
  const chain = chains[tier] ?? DEFAULT_TIER_CHAINS[tier];
  const primary = chain[0];
  const byId = new Map(providers.map((p) => [p.providerId, p]));
  let skipReason: string | undefined;

  for (let i = 0; i < chain.length; i++) {
    const c = chain[i];
    const snap = byId.get(c.provider);
    if (snap && (snap.status === "disabled" || snap.enabled === false || snap.status === "exhausted" || snap.status === "error")) {
      if (i === 0) skipReason = `${snap.label} ${snap.status} (${snap.detail})`;
      continue;
    }
    return {
      candidate: { ...c, thinkingOptionId: clampEffortForCandidate(c, effort) },
      fallbackUsed: i > 0,
      fallbackFrom: i > 0 ? primary.label : undefined,
      reason: i > 0 ? skipReason : undefined,
    };
  }
  const firstEnabled = chain.find((c) => {
    const snap = byId.get(c.provider);
    return !(snap && (snap.status === "disabled" || snap.enabled === false));
  });
  const chosen = firstEnabled ?? primary;
  return {
    candidate: { ...chosen, thinkingOptionId: clampEffortForCandidate(chosen, effort) },
    fallbackUsed: chosen !== primary,
    fallbackFrom: chosen !== primary ? primary.label : undefined,
    reason: skipReason,
  };
}

export function AutoRouterComposer(_props: PluginComposerItemProps) {
  const composer = useComposer();
  const fetchStatus = useRpc(autoRouterStatusRpc);
  const classifyRemote = useRpc(autoRouterClassifyRpc);
  const composerRef = useRef(composer);
  composerRef.current = composer;

  const localTrackRef = useRef<{
    seq: number;
    lastAppliedSignature: string;
    lastAppliedProvider: string | null;
    lastAppliedModel: string | null;
    lastAppliedAt: number;
    applying: boolean;
  }>({
    seq: 0,
    lastAppliedSignature: "",
    lastAppliedProvider: null,
    lastAppliedModel: null,
    lastAppliedAt: 0,
    applying: false,
  });

  const statusQuery = useQuery({
    queryKey: ["auto-router", "status"],
    queryFn: () => fetchStatus({}),
    staleTime: 30_000,
    refetchInterval: 45_000,
  });

  const meta = readMeta(composer.agent.metadata);
  const isDraftLike = composer.context === "draft" || composer.context === "new-workspace";
  const defaultEnabled = statusQuery.data?.defaultEnabled ?? true;
  const globalEnabled = statusQuery.data?.enabled ?? true;
  const isEnabled = isDraftLike ? (meta?.enabled ?? (globalEnabled && defaultEnabled)) : Boolean(meta?.enabled);

  // Detect manual provider/model pick by the user on THIS draft and politely pause Auto for it.
  useEffect(() => {
    if (!isDraftLike || !isEnabled) return;
    const track = localTrackRef.current;
    if (track.applying) return;
    if (!track.lastAppliedProvider || !track.lastAppliedModel) return;
    if (Date.now() - track.lastAppliedAt < 900) return;

    const currentProvider = composer.agent.provider;
    const currentModel = composer.agent.model;
    if (
      currentProvider &&
      currentModel &&
      (currentProvider !== track.lastAppliedProvider || currentModel !== track.lastAppliedModel)
    ) {
      void composer.setMetadata({
        "auto-router": {
          ...(meta ?? {}),
          enabled: false,
          manualOverride: true,
          reason: `Manual selection (${currentProvider}/${currentModel})`,
          updatedAt: new Date().toISOString(),
        } as unknown as JsonValue,
      });
    }
  }, [composer.agent.provider, composer.agent.model, isDraftLike, isEnabled]);

  // Live two-stage draft routing: Stage 0 (<1ms local) immediately + Stage 1 (borderline only, 450ms debounce)
  useEffect(() => {
    if (!isDraftLike || !isEnabled || !globalEnabled) return;

    const prompt = composer.prompt;
    const hasAttachments = composer.attachments.length > 0;
    const providers = statusQuery.data?.providers ?? [];
    const tierChains = statusQuery.data?.tierChains ?? DEFAULT_TIER_CHAINS;

    const stage0 = classifyStage0({
      prompt,
      hasAttachments,
      context: composer.context,
    });
    const localResolved = resolveCandidateClientSide(stage0.tier, stage0.effort, tierChains, providers);

    const applyCandidate = async (params: {
      tier: TierId;
      effort: EffortId;
      candidate: RouteCandidate;
      stage: string;
      fallbackUsed: boolean;
      fallbackFrom?: string;
      reason: string;
      latencyMs: number;
    }) => {
      const c = composerRef.current;
      const { candidate } = params;
      const sig = `${composer.context}|${candidate.provider}|${candidate.model}|${candidate.modeId ?? ""}|${candidate.thinkingOptionId}|${params.tier}|${params.stage}`;
      const track = localTrackRef.current;

      const alreadyMatches =
        c.agent.provider === candidate.provider &&
        c.agent.model === candidate.model &&
        c.agent.thinking === candidate.thinkingOptionId &&
        track.lastAppliedSignature === sig;
      if (alreadyMatches) return;

      // Deduplicate duplicate mounts (composer + overflow sheet) within 250ms for identical signature
      const prevGlobal = globalInFlight.get(sig) ?? 0;
      if (Date.now() - prevGlobal < 250) return;
      globalInFlight.set(sig, Date.now());

      const mySeq = ++track.seq;
      track.applying = true;
      track.lastAppliedSignature = sig;
      track.lastAppliedProvider = candidate.provider;
      track.lastAppliedModel = candidate.model;
      track.lastAppliedAt = Date.now();

      try {
        const providerChanged = c.agent.provider !== candidate.provider;
        if (providerChanged) {
          await composerRef.current.setProvider(candidate.provider).catch(() => undefined);
          if (track.seq !== mySeq) return;
        }
        // Always apply model/mode/thinking after a provider switch because setProvider resets defaults
        if (providerChanged || composerRef.current.agent.model !== candidate.model) {
          await composerRef.current.setModel(candidate.model).catch(() => undefined);
          if (track.seq !== mySeq) return;
        }
        if (candidate.modeId && (providerChanged || composerRef.current.agent.mode !== candidate.modeId)) {
          await composerRef.current.setMode(candidate.modeId).catch(() => undefined);
          if (track.seq !== mySeq) return;
        }
        if (providerChanged || composerRef.current.agent.thinking !== candidate.thinkingOptionId) {
          await composerRef.current.setThinking(candidate.thinkingOptionId).catch(() => undefined);
          if (track.seq !== mySeq) return;
        }
        await composerRef.current
          .setMetadata({
            "auto-router": {
              enabled: true,
              manualOverride: false,
              tier: params.tier,
              effort: candidate.thinkingOptionId,
              provider: candidate.provider,
              model: candidate.model,
              label: candidate.label,
              stage: params.stage,
              fallbackUsed: params.fallbackUsed,
              fallbackFrom: params.fallbackFrom ?? null,
              reason: params.reason,
              latencyMs: params.latencyMs,
              updatedAt: new Date().toISOString(),
            },
          })
          .catch(() => undefined);
      } finally {
        if (track.seq === mySeq) {
          track.lastAppliedAt = Date.now();
          track.applying = false;
        }
      }
    };

    const stage0Reason = localResolved.fallbackUsed
      ? `${stage0.reason} · fallback from ${localResolved.fallbackFrom ?? "primary"}`
      : stage0.reason;

    void applyCandidate({
      tier: stage0.tier,
      effort: localResolved.candidate.thinkingOptionId,
      candidate: localResolved.candidate,
      stage: stage0.stage,
      fallbackUsed: localResolved.fallbackUsed,
      fallbackFrom: localResolved.fallbackFrom,
      reason: stage0Reason,
      latencyMs: stage0.latencyMs,
    });

    // Only invoke Stage 1 server decider when Stage 0 is ambiguous and user paused typing >= 450ms
    if (
      stage0.stage !== "stage0" ||
      stage0.confidence !== "ambiguous" ||
      prompt.trim().length < 10 ||
      statusQuery.data?.enableStage1 === false
    ) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void classifyRemote({
        prompt,
        allowStage1: true,
        hasAttachments,
        context: composer.context,
      })
        .then((decision) => {
          if (cancelled) return;
          if (composerRef.current.prompt !== prompt) return;
          void applyCandidate({
            tier: decision.tier,
            effort: decision.effort,
            candidate: decision.candidate,
            stage: decision.stage,
            fallbackUsed: decision.fallbackUsed,
            fallbackFrom: decision.fallbackFrom,
            reason: decision.reason,
            latencyMs: decision.latencyMs,
          });
        })
        .catch(() => undefined);
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    composer.prompt,
    composer.attachments.length,
    composer.context,
    isDraftLike,
    isEnabled,
    globalEnabled,
    statusQuery.data?.refreshedAt,
  ]);

  if (!isDraftLike) {
    // Running agents stay Sticky to protect KV prompt caches (use the pill above composer to escalate).
    return null;
  }

  return (
    <Toggle
      title={isEnabled && meta?.label ? `Auto · ${meta.label} (${meta.effort ?? "low"})` : "Auto"}
      icon="Sparkles"
      value={isEnabled}
      onValueChange={async ({ value }) => {
        if (value) {
          localTrackRef.current.lastAppliedSignature = "";
          localTrackRef.current.lastAppliedProvider = null;
          localTrackRef.current.lastAppliedModel = null;
        }
        await composer.setMetadata({
          "auto-router": {
            ...(meta ?? {}),
            enabled: value,
            manualOverride: !value,
            updatedAt: new Date().toISOString(),
          } as unknown as JsonValue,
        });
      }}
    />
  );
}
