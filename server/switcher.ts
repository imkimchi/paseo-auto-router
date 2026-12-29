import { readFile } from "node:fs/promises";
import { createHostClient } from "@getpaseo/client/node";
import type { RouteCandidate } from "../shared/contracts";
import { daemonConfigPath } from "./config";

async function readDaemonListenAddress(): Promise<string> {
  try {
    const cfg = JSON.parse(await readFile(daemonConfigPath(), "utf8")) as {
      daemon?: { listen?: string };
    };
    if (typeof cfg.daemon?.listen === "string" && cfg.daemon.listen.trim()) {
      return cfg.daemon.listen.trim();
    }
  } catch {
    // fallback
  }
  return "127.0.0.1:6767";
}

export async function switchAgentToCandidate(args: {
  agentId: string;
  candidate: RouteCandidate;
  text: string;
}): Promise<void> {
  const listen = await readDaemonListenAddress();
  const client = createHostClient(listen, {
    clientId: "auto-router-switcher",
    connectTimeoutMs: 10_000,
    reconnect: { enabled: false },
  });
  try {
    await client.connect();
    await client.switchAgentProvider(args.agentId, {
      provider: args.candidate.provider,
      model: args.candidate.model,
      ...(args.candidate.modeId ? { modeId: args.candidate.modeId } : {}),
      ...(args.candidate.thinkingOptionId ? { thinkingOptionId: args.candidate.thinkingOptionId } : {}),
      text: args.text,
    });
  } finally {
    await client.close().catch(() => undefined);
  }
}
