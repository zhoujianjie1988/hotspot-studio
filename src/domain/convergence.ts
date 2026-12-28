import crypto from "node:crypto";
import type { DirectionConfig, SignalRecord } from "../types.js";

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    const keepParams = new URLSearchParams();
    for (const [k, v] of u.searchParams.entries()) {
      if (!/^utm_|^spm$|^from$|^ref$|^fbclid$/i.test(k)) {
        keepParams.set(k, v);
      }
    }
    const qs = keepParams.toString();
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}${qs ? `?${qs}` : ""}`;
  } catch {
    return trimmed.toLowerCase();
  }
}

export function extractTopicTokens(text: string): Set<string> {
  const cleaned = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .trim();
  const tokens = new Set<string>();

  // Latin words (>=2 chars)
  for (const word of cleaned.split(/\s+/)) {
    if (/^[a-z0-9]{2,}$/.test(word)) {
      tokens.add(word);
    }
  }
  // CJK bigrams for Chinese topic overlap
  const cjk = cleaned.replace(/[^\u4e00-\u9fa5]/g, "");
  for (let i = 0; i < cjk.length - 1; i++) {
    tokens.add(cjk.slice(i, i + 2));
  }
  if (cjk.length === 1) tokens.add(cjk);
  return tokens;
}

export function computeFingerprint(title: string, url: string): string {
  const normUrl = normalizeUrl(url);
  if (normUrl) {
    return crypto.createHash("sha256").update(`url:${normUrl}`).digest("hex").slice(0, 16);
  }
  const sortedTokens = [...extractTopicTokens(title)].sort().join("|");
  return crypto
    .createHash("sha256")
    .update(`title:${sortedTokens || title.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 16);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) {
    if (b.has(t)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export interface ConvergedCluster {
  cluster_id: string;
  headline: string;
  score: number;
  resonance_count: number;
  delta_tag: "new" | "rising" | "steady" | "cooling";
  signal_ids: string[];
  signals: SignalRecord[];
}

export interface PreviousClusterSnapshot {
  headline: string;
  score: number;
  resonance_count: number;
}

function computeFreshnessScore(publishedAt: string, nowMs: number): number {
  if (!publishedAt) return 5;
  const parsed = Date.parse(publishedAt);
  if (Number.isNaN(parsed)) return 5;
  const ageHours = Math.max(0, (nowMs - parsed) / 3_600_000);
  if (ageHours <= 12) return 10;
  if (ageHours <= 24) return 8.5;
  if (ageHours <= 72) return 7;
  if (ageHours <= 168) return 5;
  return 3;
}

function computeRelevanceScore(text: string, keywords: string[]): number {
  if (keywords.length === 0) return 6.5;
  const lower = text.toLowerCase();
  let hits = 0;
  for (const kw of keywords) {
    if (lower.includes(kw.toLowerCase())) hits++;
  }
  if (hits === 0) return 3;
  return Math.min(10, 5 + hits * 2.2);
}

export function convergeSignals(params: {
  signals: SignalRecord[];
  directions: DirectionConfig[];
  previousClusters?: PreviousClusterSnapshot[];
  nowMs?: number;
}): {
  updatedSignals: SignalRecord[];
  clusters: ConvergedCluster[];
} {
  const nowMs = params.nowMs ?? Date.now();
  const allKeywords = Array.from(
    new Set(params.directions.flatMap((d) => d.keywords))
  );
  const allExcludes = Array.from(
    new Set(params.directions.flatMap((d) => d.exclude_keywords.map((k) => k.toLowerCase())))
  );
  const maxPerTopic = Math.min(
    ...params.directions.map((d) => d.max_items_per_topic),
    5
  );
  const rubric = params.directions[0]?.scoring_rubric ?? {
    relevance_weight: 4,
    resonance_weight: 3.5,
    freshness_weight: 2.5,
  };
  const weightSum =
    rubric.relevance_weight + rubric.resonance_weight + rubric.freshness_weight || 10;

  // 1. Exclude unwanted keywords & exact duplicate URL+skill
  const seenKey = new Set<string>();
  const filtered: SignalRecord[] = [];
  for (const sig of params.signals) {
    const combined = `${sig.title} ${sig.summary}`.toLowerCase();
    if (allExcludes.some((ex) => combined.includes(ex))) continue;
    const dedupKey = `${sig.skill_id}::${sig.fingerprint}`;
    if (seenKey.has(dedupKey)) continue;
    seenKey.add(dedupKey);
    filtered.push({ ...sig });
  }

  // 2. Cluster across skills by canonical URL or title token similarity (>= 0.42)
  interface RawCluster {
    cluster_id: string;
    tokens: Set<string>;
    urls: Set<string>;
    items: SignalRecord[];
  }
  const rawClusters: RawCluster[] = [];

  for (const sig of filtered) {
    const normUrl = normalizeUrl(sig.url);
    const sigTokens = extractTopicTokens(sig.title);
    let matched: RawCluster | null = null;
    for (const c of rawClusters) {
      if (normUrl && c.urls.has(normUrl)) {
        matched = c;
        break;
      }
      if (jaccardSimilarity(sigTokens, c.tokens) >= 0.42) {
        matched = c;
        break;
      }
    }
    if (matched) {
      matched.items.push(sig);
      if (normUrl) matched.urls.add(normUrl);
      for (const t of sigTokens) matched.tokens.add(t);
    } else {
      const clusterId = `clu_${crypto.createHash("sha256").update(sig.fingerprint).digest("hex").slice(0, 10)}`;
      rawClusters.push({
        cluster_id: clusterId,
        tokens: new Set(sigTokens),
        urls: normUrl ? new Set([normUrl]) : new Set(),
        items: [sig],
      });
    }
  }

  // 3. Score clusters, apply maxPerTopic quota, and compute delta vs previous run
  const prevSnapshots = (params.previousClusters ?? []).map((p) => ({
    ...p,
    tokens: extractTopicTokens(p.headline),
  }));

  const clusters: ConvergedCluster[] = [];
  const updatedSignals: SignalRecord[] = [];

  for (const rc of rawClusters) {
    const uniqueSkills = new Set(rc.items.map((i) => i.skill_id));
    const resonanceCount = uniqueSkills.size;
    const resonanceScore = Math.min(10, 3.5 + (resonanceCount - 1) * 3.25);

    const cappedItems = rc.items.slice(0, maxPerTopic);
    const headline = cappedItems[0]!.title;
    const combinedText = cappedItems.map((i) => `${i.title} ${i.summary}`).join(" ");
    const relevanceScore = computeRelevanceScore(combinedText, allKeywords);
    const freshnessScore = Math.max(
      ...cappedItems.map((i) => computeFreshnessScore(i.published_at, nowMs))
    );

    const rawScore =
      (relevanceScore * rubric.relevance_weight +
        resonanceScore * rubric.resonance_weight +
        freshnessScore * rubric.freshness_weight) /
      weightSum;
    const score = Math.round(Math.min(10, Math.max(0, rawScore)) * 10) / 10;

    // Delta tag against previous committed run
    let deltaTag: "new" | "rising" | "steady" | "cooling" = "new";
    if (prevSnapshots.length > 0) {
      let bestPrev: (typeof prevSnapshots)[number] | null = null;
      let bestSim = 0;
      for (const prev of prevSnapshots) {
        const sim = jaccardSimilarity(rc.tokens, prev.tokens);
        if (sim > bestSim) {
          bestSim = sim;
          bestPrev = prev;
        }
      }
      if (bestPrev && bestSim >= 0.4) {
        if (resonanceCount > bestPrev.resonance_count || score >= bestPrev.score + 0.8) {
          deltaTag = "rising";
        } else if (score <= bestPrev.score - 0.8) {
          deltaTag = "cooling";
        } else {
          deltaTag = "steady";
        }
      }
    }

    for (const item of cappedItems) {
      item.cluster_id = rc.cluster_id;
      item.resonance_count = resonanceCount;
      item.score = score;
      item.delta_tag = deltaTag;
      updatedSignals.push(item);
    }

    clusters.push({
      cluster_id: rc.cluster_id,
      headline,
      score,
      resonance_count: resonanceCount,
      delta_tag: deltaTag,
      signal_ids: cappedItems.map((i) => i.id),
      signals: cappedItems,
    });
  }

  clusters.sort((a, b) => {
    if (b.resonance_count !== a.resonance_count) return b.resonance_count - a.resonance_count;
    return b.score - a.score;
  });

  return { updatedSignals, clusters };
}
