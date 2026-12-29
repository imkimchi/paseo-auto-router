import {
  useAgent,
  useRpc,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import {
  autoRouterStatusRpc,
  autoRouterSwitchRpc,
  autoRouterToggleProviderRpc,
  TIER_LABELS,
  type TierId,
} from "../shared/contracts";

interface AutoRouterMeta {
  enabled?: boolean;
  tier?: TierId;
  effort?: string;
  label?: string;
  stage?: string;
  fallbackUsed?: boolean;
  fallbackFrom?: string | null;
  reason?: string;
  latencyMs?: number;
}

function parseAutoMeta(meta: Readonly<Record<string, JsonValue>> | undefined): AutoRouterMeta | null {
  if (!meta) return null;
  const entry = meta["auto-router"];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  return entry as unknown as AutoRouterMeta;
}

const ESCALATION_TIERS: readonly { tier: TierId; title: string; subtitle: string }[] = [
  { tier: "casual", title: "Casual · DeepSeek Free (low)", subtitle: "일상 질문 · 일반 검색 ($0 무료)" },
  { tier: "worker", title: "Worker · DeepSeek (med)", subtitle: "단일 파일 코딩 · 스크립트" },
  { tier: "orchestrator", title: "Orchestrator · Neon (high)", subtitle: "멀티스텝 설계 · 리서치 · 구현" },
  { tier: "review", title: "Review · Opus / Neon", subtitle: "코드 리뷰 · 난제 디버깅" },
  { tier: "design", title: "Design · Fable / Neon", subtitle: "UI/UX · 비주얼 개선" },
];

function AutoRouterPopover({ theme, agentId, close }: PluginComposerPillPopoverProps) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const fetchStatus = useRpc(autoRouterStatusRpc);
  const switchAgent = useRpc(autoRouterSwitchRpc);
  const toggleProvider = useRpc(autoRouterToggleProviderRpc);

  const agentInfo = useAgent(agentId, (a) => ({
    provider: a.provider,
    model: a.model,
    thinking: a.thinkingOptionId,
    meta: a.metadata,
  }));
  const meta = parseAutoMeta(agentInfo?.meta);

  const statusQuery = useQuery({
    queryKey: ["auto-router", "status", "popover"],
    queryFn: () => fetchStatus({ refresh: true }),
    staleTime: 15_000,
  });

  const switchMutation = useMutation({
    mutationFn: (tier: TierId) => switchAgent({ agentId, tier }),
    onSuccess: (res) => {
      if (res.ok && res.switchedTo) {
        toast.show(`Switched to ${res.switchedTo.label} (${res.switchedTo.thinkingOptionId})`, {
          variant: "success",
        });
        close();
      } else {
        toast.error(res.error ?? "Switch failed");
      }
    },
    onError: (err) => {
      toast.error(String(err));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (vars: { providerId: string; enabled: boolean; label: string }) =>
      toggleProvider({ providerId: vars.providerId, enabled: vars.enabled }),
    onSuccess: (res, vars) => {
      if (res.ok) {
        toast.show(`${vars.label} ${vars.enabled ? "ON" : "OFF"}`, { variant: "success" });
        void queryClient.invalidateQueries({ queryKey: ["auto-router"] });
        void queryClient.invalidateQueries({ queryKey: ["usage-5h"] });
      } else {
        toast.error(res.error ?? "Toggle failed");
      }
    },
    onError: (err) => {
      toast.error(String(err));
    },
  });

  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;

  const statusColor = (status: string) => {
    if (status === "healthy") return theme.colors.statusSuccess;
    if (status === "low") return theme.colors.statusWarning;
    if (status === "exhausted" || status === "error") return theme.colors.statusDanger;
    return theme.colors.foregroundMuted;
  };

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600" }}>
          Auto Router · Sticky Session
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm, marginTop: 2 }}>
          {agentInfo?.provider ?? "?"}/{agentInfo?.model ?? "?"} · effort: {agentInfo?.thinking ?? meta?.effort ?? "default"}
        </Text>
        {meta?.reason ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm, marginTop: 4 }}>
            {meta.reason}
          </Text>
        ) : null}
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 14, gap: 12 }}>
        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm, fontWeight: "600" }}>
            1-Click Escalate / Switch (In-Place)
          </Text>
          {ESCALATION_TIERS.map((item) => {
            const resolved = statusQuery.data?.tierBest?.[item.tier];
            const isCurrent = meta?.tier === item.tier;
            return (
              <Pressable
                key={item.tier}
                disabled={switchMutation.isPending}
                onPress={() => switchMutation.mutate(item.tier)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: isCurrent ? theme.colors.accent : theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                  opacity: switchMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                  {item.title}
                  {resolved?.fallbackUsed ? ` → ${resolved.candidate.label}` : ""}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm - 1, marginTop: 2 }}>
                  {item.subtitle}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={{ gap: 6 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm, fontWeight: "600" }}>
            Live Provider Quota · ON/OFF
          </Text>
          {(statusQuery.data?.providers ?? []).map((p) => {
            const isOn = p.status !== "disabled" && p.enabled !== false;
            return (
              <View
                key={p.providerId}
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  paddingVertical: 4,
                  gap: 8,
                  opacity: isOn ? 1 : 0.6,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: sm }} numberOfLines={1}>
                    {p.label}
                  </Text>
                  <Text style={{ color: statusColor(p.status), fontSize: sm - 1 }} numberOfLines={1}>
                    {p.detail}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="switch"
                  accessibilityLabel={`${p.label} ${isOn ? "ON" : "OFF"}`}
                  accessibilityState={{ checked: isOn }}
                  disabled={toggleMutation.isPending}
                  onPress={() =>
                    toggleMutation.mutate({
                      providerId: p.providerId,
                      enabled: !isOn,
                      label: p.label,
                    })
                  }
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: isOn ? theme.colors.statusSuccess : theme.colors.border,
                    backgroundColor: isOn ? theme.colors.surface2 : theme.colors.surface1,
                    opacity: toggleMutation.isPending ? 0.5 : 1,
                  }}
                >
                  <Text
                    style={{
                      color: isOn ? theme.colors.statusSuccess : theme.colors.foregroundMuted,
                      fontSize: sm - 1,
                      fontWeight: "600",
                    }}
                  >
                    {isOn ? "ON" : "OFF"}
                  </Text>
                </Pressable>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

export function AutoRouterPill({ agentId, openPopover }: PluginComposerPillItemProps) {
  const agent = useAgent(agentId, (a) => ({
    model: a.model,
    thinking: a.thinkingOptionId,
    meta: a.metadata,
  }));
  const meta = parseAutoMeta(agent?.meta);
  if (!meta) return null;

  const tierLabel = meta.tier ? TIER_LABELS[meta.tier] : "Route";
  const modelLabel = meta.label ?? agent?.model ?? "Auto";
  const effort = agent?.thinking ?? meta.effort ?? "";
  const fallbackTag = meta.fallbackUsed ? " ↻" : "";
  const label = effort ? `${tierLabel} · ${modelLabel} (${effort})${fallbackTag}` : `${tierLabel} · ${modelLabel}${fallbackTag}`;

  return (
    <ComposerPill
      icon="Sparkles"
      label={label}
      title={meta.reason ?? label}
      onPress={() => openPopover(AutoRouterPopover)}
    />
  );
}
