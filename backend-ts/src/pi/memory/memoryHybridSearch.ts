/**
 * v0.4.0 M2.3：混合检索融合（FTS5 BM25 + 关键词 + 可插拔语义打分器）。
 *
 * 当前仓库没有现成的 embedding 模型通道，因此默认运行「FTS5 BM25 + 关键词」双路混合检索；
 * 通过 MemorySemanticScorer 预留标准语义扩展接口，后续接本地或 API embedding 时直接注入即可参与 RRF 融合，
 * 无需修改检索主路径。
 */

export type SemanticMemoryCandidate = {
  id: string;
  content: string;
  kind: string;
  scope: string;
  scope_id: string;
};

export type SemanticMemoryHit = {
  id: string;
  /** 语义相关度分值（越高越相关，通常在 0..1 之间）。 */
  score: number;
};

export type MemorySemanticScorer = (input: {
  query: string;
  candidates: SemanticMemoryCandidate[];
  limit: number;
}) => SemanticMemoryHit[];

const RRF_K = 60;
const BM25_RRF_WEIGHT = 120;
const SEMANTIC_RRF_WEIGHT = 180;

let activeSemanticScorer: MemorySemanticScorer | null = null;

export function setMemorySemanticScorer(scorer: MemorySemanticScorer | null): void {
  activeSemanticScorer = scorer;
}

export function getMemorySemanticScorer(): MemorySemanticScorer | null {
  return activeSemanticScorer;
}

export function rrfScore(rank: number | undefined, weight: number): number {
  if (!rank || rank <= 0) return 0;
  return weight / (RRF_K + rank);
}

/**
 * 融合三路信号（关键词命中分、FTS5 BM25 排名、语义打分器排名）。
 * 返回保留 4 位小数的正分，便于和既有 compareRankedMemory 无缝衔接。
 */
export function fuseHybridScore(input: {
  keywordScore: number;
  bm25Rank?: number;
  semanticRank?: number;
}): number {
  const total = input.keywordScore
    + rrfScore(input.bm25Rank, BM25_RRF_WEIGHT)
    + rrfScore(input.semanticRank, SEMANTIC_RRF_WEIGHT);
  return Math.round(total * 10_000) / 10_000;
}
