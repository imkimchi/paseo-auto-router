import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_TIER_CHAINS, type RouteCandidate, type TierId } from "../shared/contracts";

export interface AutoRouterConfig {
  enabled: boolean;
  defaultEnabled: boolean;
  enableStage1Decider: boolean;
  stage1TimeoutMs: number;
  stage1Model: string;
  proactiveRemainingPct: number;
  tiers: Record<TierId, RouteCandidate[]>;
}

export function paseoHome(): string {
  return process.env.PASEO_HOME || path.join(os.homedir(), ".paseo");
}

export function autoRouterConfigPath(): string {
  return path.join(paseoHome(), "auto-router.json");
}

export function providerFallbackStatePath(): string {
  return path.join(paseoHome(), "provider-fallback-state.json");
}

export function daemonConfigPath(): string {
  return path.join(paseoHome(), "config.json");
}

const DEFAULT_CONFIG: AutoRouterConfig = {
  enabled: true,
  defaultEnabled: true,
  enableStage1Decider: true,
  stage1TimeoutMs: 1200,
  stage1Model: "deepseek/deepseek-v4.1-flash-ultrafast",
  proactiveRemainingPct: 5,
  tiers: DEFAULT_TIER_CHAINS,
};

let cachedConfig: { at: number; value: AutoRouterConfig } | null = null;

export async function loadAutoRouterConfig(): Promise<AutoRouterConfig> {
  if (cachedConfig && Date.now() - cachedConfig.at < 10_000) {
    return cachedConfig.value;
  }
  try {
    const raw = JSON.parse(await readFile(autoRouterConfigPath(), "utf8")) as Partial<AutoRouterConfig>;
    const mergedTiers: Record<TierId, RouteCandidate[]> = {
      casual: Array.isArray(raw.tiers?.casual) && raw.tiers.casual.length > 0 ? raw.tiers.casual : DEFAULT_TIER_CHAINS.casual,
      worker: Array.isArray(raw.tiers?.worker) && raw.tiers.worker.length > 0 ? raw.tiers.worker : DEFAULT_TIER_CHAINS.worker,
      orchestrator:
        Array.isArray(raw.tiers?.orchestrator) && raw.tiers.orchestrator.length > 0
          ? raw.tiers.orchestrator
          : DEFAULT_TIER_CHAINS.orchestrator,
      review: Array.isArray(raw.tiers?.review) && raw.tiers.review.length > 0 ? raw.tiers.review : DEFAULT_TIER_CHAINS.review,
      design: Array.isArray(raw.tiers?.design) && raw.tiers.design.length > 0 ? raw.tiers.design : DEFAULT_TIER_CHAINS.design,
    };
    const value: AutoRouterConfig = {
      enabled: raw.enabled !== false,
      defaultEnabled: raw.defaultEnabled !== false,
      enableStage1Decider: raw.enableStage1Decider !== false,
      stage1TimeoutMs:
        typeof raw.stage1TimeoutMs === "number" && raw.stage1TimeoutMs >= 300 && raw.stage1TimeoutMs <= 5000
          ? raw.stage1TimeoutMs
          : DEFAULT_CONFIG.stage1TimeoutMs,
      stage1Model:
        typeof raw.stage1Model === "string" && raw.stage1Model.trim()
          ? raw.stage1Model.trim()
          : DEFAULT_CONFIG.stage1Model,
      proactiveRemainingPct:
        typeof raw.proactiveRemainingPct === "number" && raw.proactiveRemainingPct >= 0
          ? raw.proactiveRemainingPct
          : DEFAULT_CONFIG.proactiveRemainingPct,
      tiers: mergedTiers,
    };
    cachedConfig = { at: Date.now(), value };
    return value;
  } catch {
    cachedConfig = { at: Date.now(), value: DEFAULT_CONFIG };
    return DEFAULT_CONFIG;
  }
}
