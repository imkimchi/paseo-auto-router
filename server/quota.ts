import { execFile } from "node:child_process";
import { access, constants, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { PaseoApi } from "@getpaseo/client";
import {
  clampEffortForCandidate,
  type EffortId,
  type ProviderQuotaSnapshot,
  type RouteCandidate,
  type TierId,
  type TierResolution,
} from "../shared/contracts";
import { daemonConfigPath, loadAutoRouterConfig, paseoHome, providerFallbackStatePath } from "./config";

const execFileAsync = promisify(execFile);

interface UsageWindowLike {
  id?: string;
  usedPct?: number | null;
  remainingPct?: number | null;
  resetsAt?: string | null;
}

interface UsageReportEntryLike {
  id: string;
  sourceId: string;
  account?: { label?: string };
  fetchedAt?: string | null;
  report?: {
    status?: string;
    planLabel?: string;
    windows?: UsageWindowLike[];
    problem?: { kind?: string };
    error?: string;
  };
  loginErrors?: Array<{ harness?: string }>;
}

interface FallbackStateLike {
  cooldowns?: Record<
    string,
    {
      until?: number;
      profileKey?: string;
      profileName?: string;
      reason?: string;
    }
  >;
}

interface InternalQuotaState {
  providers: Map<string, ProviderQuotaSnapshot>;
  errorCooldownKeys: Map<string, { until: number; reason: string }>;
  refreshedAt: number;
}

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  "claude-2": "Claude (2)",
  antigravity: "Antigravity",
  "antigravity-2": "Antigravity 2",
  "antigravity-3": "Antigravity 3",
  opencode: "OpenCode",
  codebuddy: "CodeBuddy",
};

const UNAVAILABLE_RE =
  /verification\s+required|eligibility\s+check\s+failed|verify\s+your\s+account|failed\s+to\s+authenticate|oauth\s+session\s+expired|not\s+logged\s+in|oauth_org_not_allowed|can'?t\s+use\s+your\s+claude\s+subscription|plan\s+has\s+ended|payment\s+is\s+past\s+due/i;

const runtimeProviderErrors = new Map<string, { until: number; detail: string }>();

export function markProviderRuntimeError(providerId: string, detail: string, durationMs = 60 * 60_000): void {
  runtimeProviderErrors.set(providerId, {
    until: Date.now() + durationMs,
    detail: detail.replace(/\s+/g, " ").slice(0, 120),
  });
}

export function isRuntimeSubscriptionError(text: string): boolean {
  return UNAVAILABLE_RE.test(text);
}

let cachedState: InternalQuotaState = {
  providers: new Map(),
  errorCooldownKeys: new Map(),
  refreshedAt: 0,
};
let refreshInFlight: Promise<void> | null = null;
let toggleQueue: Promise<unknown> = Promise.resolve();

const PROVIDER_ID_RE = /^[a-z][a-z0-9-]*$/;

export async function readDisabledProvidersFromConfig(): Promise<Set<string>> {
  const disabled = new Set<string>();
  try {
    const raw = JSON.parse(await readFile(daemonConfigPath(), "utf8")) as {
      agents?: { providers?: Record<string, { enabled?: boolean }> };
    };
    const providers = raw?.agents?.providers ?? {};
    for (const [id, entry] of Object.entries(providers)) {
      if (entry && entry.enabled === false) {
        disabled.add(id);
      }
    }
  } catch {
    // config missing or unreadable
  }
  return disabled;
}

async function syncDisabledProvidersOverlay(): Promise<boolean> {
  const disabled = await readDisabledProvidersFromConfig();
  let reenabledAny = false;
  for (const [pid, snap] of cachedState.providers.entries()) {
    const isOff = disabled.has(pid);
    if (isOff && snap.status !== "disabled") {
      cachedState.providers.set(pid, {
        providerId: pid,
        label: PROVIDER_LABELS[pid] ?? snap.label ?? pid,
        status: "disabled",
        enabled: false,
        remainingPct: null,
        weeklyRemainingPct: null,
        resetsAt: null,
        detail: "off (disabled)",
      });
    } else if (!isOff && snap.status === "disabled") {
      cachedState.providers.set(pid, {
        ...snap,
        status: "healthy",
        enabled: true,
        detail: "available",
      });
      reenabledAny = true;
    }
  }
  for (const pid of disabled) {
    if (!cachedState.providers.has(pid) && PROVIDER_LABELS[pid]) {
      cachedState.providers.set(pid, {
        providerId: pid,
        label: PROVIDER_LABELS[pid],
        status: "disabled",
        enabled: false,
        remainingPct: null,
        weeklyRemainingPct: null,
        resetsAt: null,
        detail: "off (disabled)",
      });
    }
  }
  return reenabledAny;
}

export async function setProviderEnabled(
  providerId: string,
  enabled: boolean,
  paseo?: PaseoApi | null,
): Promise<{ ok: boolean; providerId: string; enabled: boolean; error?: string }> {
  if (!PROVIDER_ID_RE.test(providerId)) {
    return { ok: false, providerId, enabled, error: `Invalid provider id: ${providerId}` };
  }
  const run = toggleQueue.then(async () => {
    try {
      const bin = await findPaseoBin();
      const { stdout: getOut } = await execFileAsync(
        bin,
        ["daemon", "config", "get", "agents.providers", "--json"],
        { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 },
      );
      const parsed = JSON.parse(getOut) as { value?: Record<string, Record<string, unknown>> };
      const providers: Record<string, Record<string, unknown>> = {
        ...(parsed.value && typeof parsed.value === "object" ? parsed.value : {}),
      };
      const existing = providers[providerId] ? { ...providers[providerId] } : {};
      if (enabled) {
        delete existing.enabled;
        if (Object.keys(existing).length === 0) {
          delete providers[providerId];
        } else {
          providers[providerId] = existing;
        }
      } else {
        providers[providerId] = { ...existing, enabled: false };
      }

      await execFileAsync(
        bin,
        ["daemon", "config", "set", "agents.providers", JSON.stringify(providers), "--json"],
        { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 },
      );

      // Immediately update cache so UI and routing reflect the toggle without delay.
      await syncDisabledProvidersOverlay();
      await Promise.race([
        refreshQuotaCache(paseo),
        new Promise<void>((resolve) => setTimeout(resolve, 2500)),
      ]);
      return { ok: true, providerId, enabled };
    } catch (err) {
      return { ok: false, providerId, enabled, error: String(err).slice(0, 240) };
    }
  });
  toggleQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function findPaseoBin(): Promise<string> {
  const candidates = [
    process.env.PASEO_BIN,
    "/usr/bin/paseo",
    "/usr/local/bin/paseo",
    "/Applications/Paseo.app/Contents/Resources/bin/paseo",
  ].filter((x): x is string => typeof x === "string" && x.length > 0);
  for (const c of candidates) {
    try {
      await access(c, constants.X_OK);
      return c;
    } catch {
      // continue
    }
  }
  return "paseo";
}

function windowRemainingPct(w: UsageWindowLike): number | null {
  if (typeof w.remainingPct === "number" && Number.isFinite(w.remainingPct)) return w.remainingPct;
  if (typeof w.usedPct === "number" && Number.isFinite(w.usedPct)) return Math.max(0, 100 - w.usedPct);
  return null;
}

function isRelevantWindow(providerId: string, windowId?: string): boolean {
  if (!windowId) return true;
  if (providerId === "antigravity" || providerId.startsWith("antigravity-")) {
    return windowId.startsWith("gemini-");
  }
  if (providerId === "claude" || providerId.startsWith("claude-")) {
    return windowId === "five_hour" || windowId === "weekly";
  }
  return true;
}

async function resolveClaudeHints(): Promise<Record<string, { email?: string; orgUuid?: string; planTier?: string }>> {
  const hints: Record<string, { email?: string; orgUuid?: string; planTier?: string }> = {
    claude: {},
    "claude-2": {},
  };
  try {
    const authPath = path.join(paseoHome(), "provider-fallback-auth.json");
    const parsed = JSON.parse(await readFile(authPath, "utf8")) as {
      accounts?: Record<string, { email?: string; orgUuid?: string; planTier?: string }>;
    };
    for (const key of ["claude", "claude-2"]) {
      const entry = parsed.accounts?.[key];
      if (entry) hints[key] = { ...hints[key], ...entry };
    }
  } catch {
    // optional
  }
  for (const [key, dir] of [
    ["claude", ".claude"],
    ["claude-2", ".claude-2"],
  ] as const) {
    try {
      const cj = JSON.parse(await readFile(path.join(os.homedir(), dir, ".claude.json"), "utf8")) as {
        oauthAccount?: { organizationUuid?: string; emailAddress?: string };
      };
      if (cj.oauthAccount?.organizationUuid && !hints[key].orgUuid) {
        hints[key].orgUuid = cj.oauthAccount.organizationUuid;
      }
      if (cj.oauthAccount?.emailAddress && !hints[key].email) {
        hints[key].email = cj.oauthAccount.emailAddress;
      }
    } catch {
      // optional
    }
  }
  return hints;
}

function assignClaudeReports(
  reports: UsageReportEntryLike[],
  hints: Record<string, { email?: string; orgUuid?: string; planTier?: string }>,
): Array<{ providerId: string; entry: UsageReportEntryLike }> {
  const out: Array<{ providerId: string; entry: UsageReportEntryLike }> = [];
  const claudeReports = reports.filter((r) => r.sourceId === "claude");
  const assigned = new Map<UsageReportEntryLike, string>();

  const matches = (entry: UsageReportEntryLike, providerId: string): boolean => {
    const hint = hints[providerId];
    if (!hint) return false;
    if (hint.orgUuid && entry.id.includes(hint.orgUuid)) return true;
    if (hint.email && entry.account?.label?.toLowerCase() === hint.email.toLowerCase()) return true;
    const plan = entry.report?.planLabel?.toLowerCase() ?? "";
    if (hint.planTier && plan) {
      if (hint.planTier.startsWith("max") && plan.startsWith("max")) return true;
      if (hint.planTier === "pro" && plan === "pro") return true;
    }
    return false;
  };

  for (const entry of claudeReports) {
    if (entry.loginErrors?.some((e) => e.harness === "Claude (2)")) assigned.set(entry, "claude-2");
    else if (matches(entry, "claude-2") && !matches(entry, "claude")) assigned.set(entry, "claude-2");
    else if (matches(entry, "claude") && !matches(entry, "claude-2")) assigned.set(entry, "claude");
  }
  if (claudeReports.length === 2 && assigned.size === 1) {
    const taken = new Set(assigned.values());
    const other = taken.has("claude") ? "claude-2" : "claude";
    const unassigned = claudeReports.find((r) => !assigned.has(r));
    if (unassigned) assigned.set(unassigned, other);
  }
  for (const entry of claudeReports) {
    out.push({ providerId: assigned.get(entry) ?? "claude", entry });
  }
  for (const entry of reports) {
    if (entry.sourceId !== "claude") out.push({ providerId: entry.sourceId, entry });
  }
  return out;
}

function buildProviderSnapshot(
  providerId: string,
  entry: UsageReportEntryLike,
  thresholdPct: number,
  now: number,
): ProviderQuotaSnapshot {
  const label = PROVIDER_LABELS[providerId] ?? providerId;
  const rep = entry.report;
  const errText = rep?.error ?? "";

  if (rep?.status === "error" && errText && UNAVAILABLE_RE.test(errText)) {
    return {
      providerId,
      label,
      status: "error",
      remainingPct: 0,
      weeklyRemainingPct: null,
      resetsAt: null,
      detail: errText.replace(/\s+/g, " ").slice(0, 110),
    };
  }
  if (rep?.status === "unavailable") {
    const kind = rep.problem?.kind ?? "unavailable";
    return {
      providerId,
      label,
      status: "error",
      remainingPct: 0,
      weeklyRemainingPct: null,
      resetsAt: null,
      detail: `unavailable (${kind})`,
    };
  }

  const windows = Array.isArray(rep?.windows) ? rep.windows : [];
  const relevant = windows
    .filter((w) => isRelevantWindow(providerId, w.id))
    .map((w) => ({ w, rem: windowRemainingPct(w) }))
    .filter(({ w, rem }) => {
      if (rem === null) return false;
      if (!w.resetsAt) return true;
      const t = Date.parse(w.resetsAt);
      return Number.isFinite(t) && t > now;
    });

  const fiveH = relevant.find(({ w }) => w.id === "five_hour" || w.id === "gemini-5h");
  const weekly = relevant.find(({ w }) => w.id === "weekly" || w.id === "gemini-weekly");

  const fiveRem = fiveH?.rem ?? (relevant.length > 0 ? Math.min(...relevant.map((x) => x.rem as number)) : null);
  const weekRem = weekly?.rem ?? null;
  const minRem = relevant.length > 0 ? Math.min(...relevant.map((x) => x.rem as number)) : null;

  let status: ProviderQuotaSnapshot["status"] = "healthy";
  let detail = "healthy";
  let resetsAt: string | null = fiveH?.w.resetsAt ?? weekly?.w.resetsAt ?? null;

  if (minRem !== null && minRem <= thresholdPct) {
    status = "exhausted";
    const worst = relevant.reduce((a, b) => ((a.rem as number) <= (b.rem as number) ? a : b));
    resetsAt = worst.w.resetsAt ?? resetsAt;
    detail = `${worst.w.id ?? "window"} ${Math.round(worst.rem as number)}% left`;
  } else if (minRem !== null && minRem <= 20) {
    status = "low";
    detail = `5h ${fiveRem !== null ? `${Math.round(fiveRem)}%` : "?"}${weekRem !== null ? ` · wk ${Math.round(weekRem)}%` : ""}`;
  } else if (fiveRem !== null || weekRem !== null) {
    detail = `5h ${fiveRem !== null ? `${Math.round(fiveRem)}%` : "?"}${weekRem !== null ? ` · wk ${Math.round(weekRem)}%` : ""}`;
  } else if (rep?.status === "error" && errText) {
    // Transient usage API rate-limit (e.g. "Rate limited by Claude.") -> keep healthy if cached windows exist or unknown
    status = "unknown";
    detail = errText.replace(/\s+/g, " ").slice(0, 80);
  }

  return {
    providerId,
    label,
    status,
    remainingPct: fiveRem !== null ? Number(fiveRem.toFixed(1)) : null,
    weeklyRemainingPct: weekRem !== null ? Number(weekRem.toFixed(1)) : null,
    resetsAt,
    detail,
  };
}

export async function refreshQuotaCache(paseo?: PaseoApi | null): Promise<void> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    try {
      const cfg = await loadAutoRouterConfig();
      const disabledProviders = await readDisabledProvidersFromConfig();
      const now = Date.now();
      const nextProviders = new Map<string, ProviderQuotaSnapshot>();
      const nextCooldowns = new Map<string, { until: number; reason: string }>();

      // 1. Read provider-fallback-state.json error cooldowns
      try {
        const parsed = JSON.parse(await readFile(providerFallbackStatePath(), "utf8")) as FallbackStateLike;
        for (const [key, entry] of Object.entries(parsed.cooldowns ?? {})) {
          if (entry && typeof entry.until === "number" && entry.until > now) {
            nextCooldowns.set(key, { until: entry.until, reason: entry.reason ?? "cooldown" });
          }
        }
      } catch {
        // optional
      }

      // 2. Read live usage windows from `paseo usage ls --json`
      try {
        const bin = await findPaseoBin();
        const { stdout } = await execFileAsync(bin, ["usage", "ls", "--json"], {
          timeout: 12_000,
          maxBuffer: 8 * 1024 * 1024,
        });
        const reports = JSON.parse(stdout) as UsageReportEntryLike[];
        if (Array.isArray(reports)) {
          const hints = await resolveClaudeHints();
          for (const { providerId, entry } of assignClaudeReports(reports, hints)) {
            nextProviders.set(providerId, buildProviderSnapshot(providerId, entry, cfg.proactiveRemainingPct, now));
          }
        }
      } catch (err) {
        console.error("[auto-router] usage ls failed:", String(err).slice(0, 160));
      }

      // 3. Check live provider availability if PaseoApi is available
      if (paseo) {
        try {
          const avail = await paseo.providers.listAvailable({ requestId: `auto-router-avail-${now}` });
          for (const p of avail.providers ?? []) {
            if (!p.available) {
              nextProviders.set(p.provider, {
                providerId: p.provider,
                label: PROVIDER_LABELS[p.provider] ?? p.provider,
                status: "error",
                remainingPct: 0,
                weeklyRemainingPct: null,
                resetsAt: null,
                detail: p.error ? p.error.slice(0, 100) : "provider unavailable",
              });
            } else if (!nextProviders.has(p.provider) && PROVIDER_LABELS[p.provider]) {
              nextProviders.set(p.provider, {
                providerId: p.provider,
                label: PROVIDER_LABELS[p.provider],
                status: "healthy",
                remainingPct: null,
                weeklyRemainingPct: null,
                resetsAt: null,
                detail: "available",
              });
            }
          }
        } catch {
          // optional
        }
      }

      // Ensure core providers are always represented and apply config.json enabled=false overrides
      for (const pid of ["claude", "claude-2", "antigravity", "antigravity-2", "antigravity-3", "opencode", "codebuddy"]) {
        if (disabledProviders.has(pid)) {
          nextProviders.set(pid, {
            providerId: pid,
            label: PROVIDER_LABELS[pid] ?? pid,
            status: "disabled",
            enabled: false,
            remainingPct: null,
            weeklyRemainingPct: null,
            resetsAt: null,
            detail: "off (disabled)",
          });
          continue;
        }
        const existing = nextProviders.get(pid);
        if (existing) {
          nextProviders.set(pid, { ...existing, enabled: true });
        } else {
          nextProviders.set(pid, {
            providerId: pid,
            label: PROVIDER_LABELS[pid] ?? pid,
            status: "healthy",
            enabled: true,
            remainingPct: null,
            weeklyRemainingPct: null,
            resetsAt: null,
            detail: "available",
          });
        }
      }
      for (const pid of disabledProviders) {
        if (!nextProviders.has(pid) && PROVIDER_LABELS[pid]) {
          nextProviders.set(pid, {
            providerId: pid,
            label: PROVIDER_LABELS[pid],
            status: "disabled",
            enabled: false,
            remainingPct: null,
            weeklyRemainingPct: null,
            resetsAt: null,
            detail: "off (disabled)",
          });
        }
      }

      cachedState = {
        providers: nextProviders,
        errorCooldownKeys: nextCooldowns,
        refreshedAt: now,
      };
    } finally {
      refreshInFlight = null;
    }
  })();
  return refreshInFlight;
}

export async function ensureFreshQuota(paseo?: PaseoApi | null, force = false): Promise<void> {
  const reenabled = cachedState.refreshedAt > 0 ? await syncDisabledProvidersOverlay() : false;
  const age = Date.now() - cachedState.refreshedAt;
  if (!force && !reenabled && cachedState.refreshedAt > 0 && age < 60_000) return;
  if (cachedState.refreshedAt === 0 || force || reenabled) {
    await Promise.race([
      refreshQuotaCache(paseo),
      new Promise<void>((resolve) => setTimeout(resolve, 2500)),
    ]);
    return;
  }
  // Stale-while-revalidate: trigger refresh in background without adding latency
  void refreshQuotaCache(paseo);
}

export function getQuotaSnapshots(): ProviderQuotaSnapshot[] {
  const now = Date.now();
  const ordered = ["claude", "claude-2", "antigravity", "antigravity-3", "antigravity-2", "opencode", "codebuddy"];
  const result: ProviderQuotaSnapshot[] = [];
  for (const id of ordered) {
    const snap = cachedState.providers.get(id);
    if (snap && (snap.status === "disabled" || snap.enabled === false)) {
      result.push(snap);
      continue;
    }
    const rtErr = runtimeProviderErrors.get(id);
    if (rtErr && rtErr.until > now) {
      result.push({
        providerId: id,
        label: PROVIDER_LABELS[id] ?? id,
        status: "error",
        enabled: true,
        remainingPct: 0,
        weeklyRemainingPct: null,
        resetsAt: null,
        detail: rtErr.detail,
      });
      continue;
    }
    if (snap) result.push(snap);
  }
  return result;
}

export function getQuotaRefreshedAtIso(): string {
  return cachedState.refreshedAt > 0 ? new Date(cachedState.refreshedAt).toISOString() : new Date().toISOString();
}

export function isCandidateUnavailable(candidate: RouteCandidate): string | null {
  const snap = cachedState.providers.get(candidate.provider);
  if (snap && (snap.status === "disabled" || snap.enabled === false)) {
    return `${snap.label} disabled (off)`;
  }
  const now = Date.now();
  const rtErr = runtimeProviderErrors.get(candidate.provider);
  if (rtErr && rtErr.until > now) {
    return `${PROVIDER_LABELS[candidate.provider] ?? candidate.provider} error (${rtErr.detail})`;
  }
  const key = `${candidate.provider}/${candidate.model}`;
  const errCd = cachedState.errorCooldownKeys.get(key);
  if (errCd && errCd.until > now) {
    return `cooldown: ${errCd.reason}`;
  }
  if (!snap) return null;
  if (snap.status === "exhausted" || snap.status === "error") {
    return `${snap.label} ${snap.status} (${snap.detail})`;
  }
  return null;
}

export function resolveCandidateForTier(
  tier: TierId,
  effort: EffortId,
  chains: Record<TierId, RouteCandidate[]>,
): TierResolution {
  const chain = chains[tier];
  const primary = chain[0];
  let firstSkipReason: string | undefined;

  for (let i = 0; i < chain.length; i++) {
    const candidate = chain[i];
    const skip = isCandidateUnavailable(candidate);
    if (!skip) {
      const adjusted: RouteCandidate = {
        ...candidate,
        thinkingOptionId: clampEffortForCandidate(candidate, effort),
      };
      return {
        tier,
        candidate: adjusted,
        fallbackUsed: i > 0,
        fallbackFrom: i > 0 ? primary.label : undefined,
        reason: i > 0 ? firstSkipReason : undefined,
      };
    }
    if (i === 0) firstSkipReason = skip;
  }

  // Every candidate in chain is exhausted/errored/disabled — prefer first non-disabled candidate over a disabled primary
  const firstEnabled = chain.find((c) => {
    const snap = cachedState.providers.get(c.provider);
    return !(snap && (snap.status === "disabled" || snap.enabled === false));
  });
  const chosen = firstEnabled ?? primary;
  return {
    tier,
    candidate: {
      ...chosen,
      thinkingOptionId: clampEffortForCandidate(chosen, effort),
    },
    fallbackUsed: chosen !== primary,
    fallbackFrom: chosen !== primary ? primary.label : undefined,
    reason: firstSkipReason ? `All fallbacks cooled (${firstSkipReason})` : undefined,
  };
}
