import type { EffortId, TierId } from "./contracts";

export interface Stage0Classification {
  tier: TierId;
  effort: EffortId;
  stage: "prefix" | "stage0";
  confidence: "high" | "ambiguous";
  reason: string;
  signals: string[];
  scores: Record<TierId, number>;
  latencyMs: number;
}

export interface Stage0Input {
  prompt: string;
  hasAttachments?: boolean;
  context?: "draft" | "new-workspace" | "agent";
}

interface RulePattern {
  regex: RegExp;
  weight: number;
  label: string;
}

const PREFIX_TIER_MAP: Record<string, TierId> = {
  "/sonnet": "casual",
  "/casual": "casual",
  "/chat": "casual",
  "/quick": "casual",
  "/worker": "worker",
  "/fast": "worker",
  "/deepseek": "worker",
  "/neon": "orchestrator",
  "/orch": "orchestrator",
  "/orchestrator": "orchestrator",
  "/deep": "orchestrator",
  "/opus": "review",
  "/review": "review",
  "/debug": "review",
  "/design": "design",
  "/fable": "design",
  "/ui": "design",
};

const PREFIX_EFFORT_MAP: Record<string, EffortId> = {
  "/low": "low",
  "/med": "medium",
  "/medium": "medium",
  "/high": "high",
  "/xhigh": "xhigh",
  "/max": "xhigh",
};

const ORCHESTRATOR_RULES: RulePattern[] = [
  {
    regex:
      /(?:알아서\s*(?:다|끝까지|베스트|최적|구현|넣어|만들어)|끝까지\s*(?:해줘|진행|완료)|전체\s*(?:리팩토링|구조|뜯어|개편|마이그레이션)|처음부터\s*끝까지|플러그인\s*(?:만들|개발|구현)|서브에이전트|오케스트레|워크플로우\s*(?:설계|구축|만들)|아키텍처\s*(?:설계|재설계|구상)|리서치\s*(?:하고|해서|좀\s*해봐)|조사해\s*(?:봐|줘)|다\s*돌려|PR\s*(?:올려|생성|만들어)|배포까지)/i,
    weight: 4.0,
    label: "ko:orchestration",
  },
  {
    regex:
      /\b(?:end[- ]to[- ]end|from scratch|architect(?:ure)?|refactor\s+(?:the\s+)?(?:whole|entire|across)|multi[- ]?(?:file|step|agent|lane)|subagent|orchestrat\w*|research\s+(?:and\s+)?(?:build|implement|best\s+practices)|best\s+practices?\s+.*research|migrat(?:e|ion)\s+plan|build\s+a\s+(?:full|complete|new)\s+(?:plugin|service|system|app)|ship\s+it|open\s+a?\s*pr)\b/i,
    weight: 4.0,
    label: "en:orchestration",
  },
  {
    regex:
      /(?:리서치|조사|알아봐|찾아봐|비교\s*분석|트레이드오프|벤치마크|최신\s*(?:논문|동향|트렌드)|딥\s*리서치|\bresearch\b|\binvestigate\b|\btrade[- ]?offs?\b|\bbenchmarks?\b)/i,
    weight: 2.6,
    label: "research-depth",
  },
  {
    regex: /(?:구현하고\s*테스트|만들고\s*테스트|테스트까지|설치하고\s*검증|e2e\s*테스트|통합\s*테스트|\bimplement\s+and\s+test\b|\bplan\s+and\s+implement\b)/i,
    weight: 3.0,
    label: "build-and-verify",
  },
  {
    regex: /(?:시스템\s*설계|인프라|파이프라인|데몬|systemd|docker|k8s|CI\/CD|github\s*actions|라우터\s*(?:구현|설계)|플러그인)/i,
    weight: 2.0,
    label: "systems-scope",
  },
];

const REVIEW_RULES: RulePattern[] = [
  {
    regex:
      /(?:코드\s*리뷰|리뷰해\s*줘|보안\s*(?:감사|점검|취약점)|취약점\s*(?:찾아|분석)|원인\s*(?:분석|찾아)|근본\s*원인|레이스\s*컨디션|데드락|메모리\s*누수|크래시\s*원인|프로덕션\s*(?:버그|장애)|회귀\s*버그)/i,
    weight: 4.2,
    label: "ko:review-debug",
  },
  {
    regex:
      /\b(?:code\s*review|review\s+(?:this|my)\s+(?:pr|diff|code|changes)|security\s+audit|vulnerabilit\w*|root\s*cause|race\s+condition|deadlock|memory\s+leak|postmortem|production\s+(?:incident|outage|bug)|regression)\b/i,
    weight: 4.2,
    label: "en:review-debug",
  },
  {
    regex: /(?:git\s+diff|diff\s+--git|@@\s*-\d+,\d+\s+\+\d+,\d+\s*@@|PR\s*#\d+|pull\s+request)/i,
    weight: 2.5,
    label: "diff-context",
  },
];

const DESIGN_RULES: RulePattern[] = [
  {
    regex:
      /(?:UI\/?UX|디자인\s*(?:시스템|개선|리뉴얼|시안|레퍼런스|잡아|예쁘게)|레이아웃\s*(?:개선|다시|예쁘게)|애니메이션\s*(?:넣어|구현|다듬)|비주얼\s*(?:개선|폴리시)|랜딩\s*페이지|다크\s*모드\s*팔레트|타이포그래피|아이콘\s*디자인|로고\s*디자인|목업|와이어프레임)/i,
    weight: 4.2,
    label: "ko:design-ui",
  },
  {
    regex:
      /\b(?:ui\/?ux|design\s+system|visual\s+polish|redesign|landing\s+page|typography|color\s+palette|micro[- ]?interactions?|wireframe|mockup|figma|aesthetic|make\s+it\s+look\s+(?:better|cleaner|modern|sleek))\b/i,
    weight: 4.2,
    label: "en:design-ui",
  },
  {
    regex: /(?:css|tailwind|react\s+native\s+style|컴포넌트\s*(?:스타일|디자인)|화면\s*구성|대시보드\s*(?:UI|디자인))/i,
    weight: 2.0,
    label: "frontend-styling",
  },
];

const WORKER_RULES: RulePattern[] = [
  {
    regex:
      /(?:함수\s*(?:짜줘|작성|만들어)|스크립트\s*(?:짜줘|작성|만들어)|정규식|SQL\s*(?:쿼리|짜줘)|테스트\s*코드\s*(?:짜줘|작성)|타입\s*(?:에러|고쳐)|버그\s*(?:고쳐|수정)|에러\s*(?:고쳐|수정|해결)|파싱\s*(?:코드|해줘)|한\s*줄\s*명령어|bash\s*명령|jq\s*명령|단일\s*파일|리네임|보일러플레이트)/i,
    weight: 3.4,
    label: "ko:worker-code",
  },
  {
    regex:
      /\b(?:write\s+a\s+(?:script|function|regex|query|test)|unit\s+test|fix\s+(?:this|the)\s+(?:type|lint|syntax|build|error|bug)|one[- ]liner|bash\s+command|sql\s+query|parse\s+(?:this|json|csv|logs?)|boilerplate|rename\s+\w+|add\s+logging)\b/i,
    weight: 3.4,
    label: "en:worker-code",
  },
  {
    regex: /(?:```[\s\S]{10,}|Traceback \(most recent call last\)|TypeError:|ReferenceError:|SyntaxError:|ENOENT:|TS\d{4}:)/,
    weight: 2.2,
    label: "code-or-trace",
  },
  {
    regex: /(?:\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._/-]+\.(?:ts|tsx|js|jsx|py|go|rs|json|sh|sql|yaml|yml|md)\b|\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|py|go|rs|json|sh)\b)/,
    weight: 1.8,
    label: "file-path",
  },
];

const CASUAL_RULES: RulePattern[] = [
  {
    regex:
      /(?:^|\s)(?:안녕|ㅎㅇ|하이|고마워|땡큐|점심|저녁|메뉴\s*추천|날씨|농담|심심|기분|커피|여행\s*추천|영화\s*추천|책\s*추천|영어\s*표현|번역해\s*줘|영어로\s*뭐|한국어로\s*뭐|뜻이\s*뭐|무슨\s*뜻|차이가\s*뭐|쉽게\s*설명|간단히\s*설명|한\s*줄\s*요약|요약해\s*줘|문장\s*다듬|맞춤법|오타\s*수정|이메일\s*초안|답장\s*초안|어떻게\s*생각해)/i,
    weight: 3.8,
    label: "ko:casual-qa",
  },
  {
    regex:
      /\b(?:hi|hello|hey|thanks|thank you|what\s+is|what's|who\s+is|when\s+did|explain\s+(?:briefly|simply|like\s+i'm)|translate\s+|summarize\s+|tldr|tl;dr|difference\s+between|how\s+do\s+you\s+say|proofread|rewrite\s+this\s+(?:email|sentence|message)|quick\s+question|recommend\s+a\s+(?:movie|book|restaurant|lunch))\b/i,
    weight: 3.8,
    label: "en:casual-qa",
  },
];

const HIGH_EFFORT_TRIGGERS =
  /(?:최적화|증명|수학|알고리즘|복잡도|트레이드오프|깊게\s*생각|꼼꼼히|철저하게|완벽하게|정밀\s*분석|근본\s*원인|보안\s*감사|전체\s*설계|\bprove\b|\btheorem\b|\bformal\b|\bdeep\s+dive\b|\bthoroughly\b|\bedge\s+cases?\b|\bsecurity\s+audit\b|\bdistributed\b|\bconcurrency\b|\brace\s+condition\b)/i;

const XHIGH_TRIGGERS =
  /(?:수학적\s*증명|형식\s*검증|극한\s*최적화|초고난도|\bformal\s+verification\b|\bmathematical\s+proof\b|\bcompetition\s+math\b|\bxhigh\b|\bultracode\b|\bdeepest\s+reasoning\b)/i;

function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}

function parseLeadingPrefixes(rawPrompt: string): {
  tierOverride?: TierId;
  effortOverride?: EffortId;
  strippedPrompt: string;
  matchedPrefixes: string[];
} {
  let rest = rawPrompt.trim();
  let tierOverride: TierId | undefined;
  let effortOverride: EffortId | undefined;
  const matchedPrefixes: string[] = [];

  for (let i = 0; i < 3; i++) {
    const m = rest.match(/^(\/[a-zA-Z0-9_-]+)(?:\s+|$)/);
    if (!m) break;
    const token = m[1].toLowerCase();
    if (!tierOverride && PREFIX_TIER_MAP[token]) {
      tierOverride = PREFIX_TIER_MAP[token];
      matchedPrefixes.push(token);
      rest = rest.slice(m[0].length).trimStart();
      continue;
    }
    if (!effortOverride && PREFIX_EFFORT_MAP[token]) {
      effortOverride = PREFIX_EFFORT_MAP[token];
      matchedPrefixes.push(token);
      rest = rest.slice(m[0].length).trimStart();
      continue;
    }
    break;
  }

  return { tierOverride, effortOverride, strippedPrompt: rest, matchedPrefixes };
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

export function classifyStage0(input: Stage0Input): Stage0Classification {
  const started = nowMs();
  const raw = input.prompt ?? "";
  const trimmed = raw.trim();

  const scores: Record<TierId, number> = {
    casual: 0.6, // slight prior for everyday chat when prompt is empty/tiny
    worker: 0,
    orchestrator: 0,
    review: 0,
    design: 0,
  };
  const signals: string[] = [];

  if (!trimmed) {
    return {
      tier: "casual",
      effort: "low",
      stage: "stage0",
      confidence: "high",
      reason: "Empty draft defaults to free everyday tier (DeepSeek Free · low)",
      signals: ["empty-draft"],
      scores,
      latencyMs: Math.max(0.1, Number((nowMs() - started).toFixed(2))),
    };
  }

  const { tierOverride, effortOverride, strippedPrompt, matchedPrefixes } = parseLeadingPrefixes(trimmed);
  if (tierOverride) {
    const effort = effortOverride ?? defaultEffortForTier(tierOverride);
    return {
      tier: tierOverride,
      effort,
      stage: "prefix",
      confidence: "high",
      reason: `Explicit prefix override (${matchedPrefixes.join(" ")})`,
      signals: matchedPrefixes.map((p) => `prefix:${p}`),
      scores: { ...scores, [tierOverride]: 10 },
      latencyMs: Math.max(0.1, Number((nowMs() - started).toFixed(2))),
    };
  }

  const text = strippedPrompt || trimmed;
  const charLen = text.length;
  const lineCount = text.split(/\r?\n/).length;
  const hasCodeFence = /```/.test(text);
  const hasNumberedSteps = /(?:^|\n)\s*(?:\d+[.)]|[-*])\s+\S+/m.test(text) && lineCount >= 3;
  const multiClauseConnectors = (text.match(/(?:그리고|하고\s*나서|그\s*다음|동시에|추가로|\band\s+then\b|\bafter\s+that\b|\balso\b)/gi) ?? []).length;

  // Apply pattern banks
  for (const r of ORCHESTRATOR_RULES) {
    if (r.regex.test(text)) {
      scores.orchestrator += r.weight;
      signals.push(r.label);
    }
  }
  for (const r of REVIEW_RULES) {
    if (r.regex.test(text)) {
      scores.review += r.weight;
      signals.push(r.label);
    }
  }
  for (const r of DESIGN_RULES) {
    if (r.regex.test(text)) {
      scores.design += r.weight;
      signals.push(r.label);
    }
  }
  for (const r of WORKER_RULES) {
    if (r.regex.test(text)) {
      scores.worker += r.weight;
      signals.push(r.label);
    }
  }
  for (const r of CASUAL_RULES) {
    if (r.regex.test(text)) {
      scores.casual += r.weight;
      signals.push(r.label);
    }
  }

const TECHNICAL_DOMAIN_HINT =
  /(?:결제|구조|서버|데이터베이스|DB|API|코드|성능|배포|인프라|모델|라우팅|쿼리|캐시|인증|권한|에러|로그|토큰|프롬프트|서비스|아키텍처|버그|트래픽|스케일|웹훅|큐|백엔드|프론트엔드|\b(?:backend|frontend|database|schema|billing|payment|auth|oauth|cache|latency|throughput|deploy|infra|routing|webhook|queue|microservice|monorepo)\b)/i;

function effectiveTextLength(text: string): number {
  let len = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Hangul / CJK pack ~2.5x semantic density per character compared to English
    len += code >= 0x3000 ? 2.5 : 1;
  }
  return Math.round(len);
}

  // Structural dimensions (CJK-aware length, lines, multi-step structure, attachments, context)
  const effLen = effectiveTextLength(text);
  const hasTechDomain = TECHNICAL_DOMAIN_HINT.test(text);

  if (effLen <= 45 && !hasCodeFence && !hasTechDomain && signals.length === 0) {
    scores.casual += 2.2;
    signals.push("short-message");
  } else if (effLen >= 420 && effLen < 1050) {
    scores.orchestrator += 1.4;
    scores.worker += 0.9;
    signals.push("long-prompt");
  } else if (effLen >= 1050) {
    scores.orchestrator += 2.6;
    signals.push("very-long-prompt");
  }

  if (hasNumberedSteps) {
    scores.orchestrator += 1.8;
    signals.push("multi-step-list");
  }
  if (multiClauseConnectors >= 2) {
    scores.orchestrator += 1.2;
    signals.push("multi-clause");
  }
  if (lineCount >= 12 && !hasCodeFence) {
    scores.orchestrator += 1.0;
    signals.push("multi-paragraph");
  }
  if (input.hasAttachments) {
    scores.orchestrator += 0.8;
    scores.review += 0.6;
    signals.push("has-attachments");
  }
  if (input.context === "new-workspace" && (scores.worker > 0 || scores.orchestrator > 0)) {
    scores.orchestrator += 0.8;
    signals.push("new-workspace-context");
  }

  // Casual question with a simple code term ("React useEffect가 뭐야?") should stay casual, not worker
  const pureExplainQuestion =
    /(?:뭐야|뭐지|뭔가요|알려줘|설명해줘|차이가\s*뭐|\bwhat\s+is\b|\bexplain\b|\bdifference\s+between\b)/i.test(text) &&
    !/(?:수정|고쳐|구현|짜줘|만들어|리팩토링|작성|테스트|\bfix\b|\bimplement\b|\bbuild\b|\brefactor\b|\bwrite\b)/i.test(text);
  if (pureExplainQuestion && effLen < 280 && !hasCodeFence) {
    scores.casual += 2.4;
    signals.push("conceptual-question");
  }

  // Rank tiers
  const ranked = (Object.entries(scores) as Array<[TierId, number]>).sort((a, b) => b[1] - a[1]);
  const [bestTier, bestScore] = ranked[0];
  const [, secondScore] = ranked[1];
  const margin = bestScore - secondScore;

  // Determine confidence: clear winners settle in <1ms; tight margins or mid-length low-signal prompts go to Stage 1
  let confidence: "high" | "ambiguous" = "high";
  if (bestScore < 2.2 && effLen > 32) {
    confidence = "ambiguous";
  } else if (margin < 1.2 && effLen > 24) {
    confidence = "ambiguous";
  } else if (bestTier === "casual" && hasTechDomain && !pureExplainQuestion && effLen > 40) {
    confidence = "ambiguous";
  } else if (bestTier === "casual" && effLen > 220 && !pureExplainQuestion) {
    confidence = "ambiguous";
  }

  // Compute dynamic reasoning effort
  let effort: EffortId = effortOverride ?? defaultEffortForTier(bestTier);
  if (!effortOverride) {
    const hasHighTrigger = HIGH_EFFORT_TRIGGERS.test(text);
    const hasXHighTrigger = XHIGH_TRIGGERS.test(text);

    if (bestTier === "casual") {
      effort = hasHighTrigger || effLen > 400 || hasNumberedSteps ? "medium" : "low";
    } else if (bestTier === "worker") {
      if (hasHighTrigger || effLen > 750) effort = "high";
      else if (effLen < 35 && !hasCodeFence) effort = "low";
      else effort = "medium";
    } else if (bestTier === "orchestrator") {
      effort = hasXHighTrigger ? "xhigh" : "high";
    } else if (bestTier === "review") {
      effort = hasHighTrigger || effLen > 600 ? "high" : "medium";
    } else if (bestTier === "design") {
      effort = hasHighTrigger || effLen > 600 ? "high" : "medium";
    }
  }

  const reason =
    signals.length > 0
      ? `Stage 0 (${signals.slice(0, 3).join(", ")}) → ${bestTier} · ${effort}`
      : `Stage 0 default → ${bestTier} · ${effort}`;

  return {
    tier: bestTier,
    effort,
    stage: "stage0",
    confidence,
    reason,
    signals,
    scores,
    latencyMs: Math.max(0.1, Number((nowMs() - started).toFixed(2))),
  };
}
