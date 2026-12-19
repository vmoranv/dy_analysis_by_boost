// 监督学习排序：历史=正类、负例=负类，训练线性分类器打分。
//
// 实测依据（难负例 198 条，评估池固定，详见 docs/research.md §5.7 / §5.9）：
//   TF-IDF 质心        R@20 = 0.050   ← 无参数基线
//   LR char(2,4)      R@20 = 0.540   ← 按批留出（真实泛化）
//   LR char(2,4)      R@20 = 0.670   ← 训练=评估（乐观口径，会虚高）
// 生产口径必须按批留出训练，见下面 buildProductionNegatives 的说明。
//
// 实现用 TF-IDF(char 2-4gram) + 梯度下降逻辑回归，不引入任何依赖。
// 样本量 114 正 + 198 负、特征上万维时必须强正则（l2 大），否则直接过拟合。

import { buildIndex, tokenizeQuery } from './engine.mjs';

const CHAR_N = [2, 4];
// minDf=1 是必须的：实测 minDf=3 会把 R@20 从 0.70 砍到 0.15。
// 代价是 topFeatures 会被「第N集」这类只出现一次的噪声占满，
// 所以 topFeatures 单独用较大的 minDf（见该函数）。
const DEFAULT_MINDF = 1;

/** char ngram 特征：中文短 tag 的字面重合比词级更稳（tag 常是游戏名/角色名/梗） */
function charFeatures(text, out) {
  const s = text.toLowerCase();
  const padded = ` ${s} `;
  for (let n = CHAR_N[0]; n <= CHAR_N[1]; n++) {
    for (let i = 0; i + n <= padded.length; i++) out.add(padded.slice(i, i + n));
  }
  return out;
}

function docOf(it) {
  return `${it.desc ?? ''} ${(it.tags ?? []).join(' ')}`;
}

/** L2 归一化 TF-IDF 向量；idf 里没有的特征直接丢（未达 minDf） */
function toVec(fs, idf) {
  const v = new Map();
  let norm = 0;
  for (const f of fs) {
    const x = idf.get(f);
    if (x === undefined) continue;
    v.set(f, x);
    norm += x * x;
  }
  norm = Math.sqrt(norm) || 1;
  for (const [f, x] of v) v.set(f, x / norm);
  return v;
}

/** 逻辑回归训练，返回权重和 idf。history=正类，negatives=负类。 */
function train(history, negatives, { epochs = 2000, lr = 1, l2 = 1, minDf = DEFAULT_MINDF } = {}) {
  const docs = [...history, ...negatives].map(docOf);
  const labels = [...history.map(() => 1), ...negatives.map(() => 0)];

  const df = new Map();
  const perDoc = docs.map((d) => {
    const fs = charFeatures(d, new Set());
    for (const f of fs) df.set(f, (df.get(f) ?? 0) + 1);
    return fs;
  });
  const n = docs.length;
  const idf = new Map();
  for (const [f, c] of df) {
    if (c < minDf) continue;
    idf.set(f, Math.log((n + 1) / (c + 1)) + 1);
  }

  const X = perDoc.map((fs) => toVec(fs, idf));
  const w = new Map();
  let b = 0;
  const posWeight = negatives.length / Math.max(1, history.length); // 类别不平衡补偿

  for (let ep = 0; ep < epochs; ep++) {
    for (let i = 0; i < X.length; i++) {
      let z = b;
      for (const [f, v] of X[i]) z += (w.get(f) ?? 0) * v;
      const p = 1 / (1 + Math.exp(-z));
      const g = (p - labels[i]) * (labels[i] ? posWeight : 1);
      for (const [f, v] of X[i]) w.set(f, (w.get(f) ?? 0) - lr * (g * v + l2 * (w.get(f) ?? 0)));
      b -= lr * g;
    }
  }
  return { w, b, idf };
}

/**
 * 训练 + 打分。返回 candidates 的 decision score（越大越像正类）。
 * minDf 默认 1：实测 minDf=3 会把难负例上的 R@20 从 0.70 砍到 0.15
 *（char ngram 里很多有判别力的片段只出现 1-2 次）。
 */
export function supervisedScores(history, negatives, candidates, { epochs = 2000, lr = 1, l2 = 1, minDf = DEFAULT_MINDF } = {}) {
  const { w, b, idf } = train(history, negatives, { epochs, lr, l2, minDf });

  const out = [];
  for (const c of candidates) {
    const v = toVec(charFeatures(docOf(c), new Set()), idf);
    let z = b;
    for (const [f, x] of v) z += (w.get(f) ?? 0) * x;
    out.push(z);
  }
  return out;
}

/** 打分降序排序，返回 candidates 的下标顺序 */
export function supervisedRank(history, negatives, candidates, opts) {
  const scores = supervisedScores(history, negatives, candidates, opts);
  return scores
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.i);
}

/**
 * 训练出的 top 特征，用于人读（正权重=该用户偏好，负权重=排斥）。
 * 这里默认 minDf=3：只看一次的特征排序权重最高但全是「第N集」这类噪声，
 * 人读时必须滤掉。注意这只影响可读性，不影响打分（打分用 minDf=1）。
 */
export function topFeatures(history, negatives, n = 20, opts = {}) {
  const { w } = train(history, negatives, { epochs: 2000, lr: 1, l2: 1, minDf: 3, ...opts });
  return [...w]
    .sort((a, b2) => Math.abs(b2[1]) - Math.abs(a[1]))
    .slice(0, n)
    .map(([f, x]) => ({ feature: f, weight: Number(x.toFixed(4)) }));
}

/**
 * 生产口径的负例集：按 batch 抽一部分不参与训练，留作「没见过」的自检集。
 *
 * 为什么不能全量训练（全量训练=模式 A 的 0.670）：
 *   负例共享引流话术（"感谢抖音" "原来…才是抖音…"），全量训练时分类器会学到
 *   「有没有这些句式」这种分布指纹（topFeatures 实证权重最大的是 "ar" "都没" " 为什么"）。
 *   候选来自新一批搜索时句式分布变了，模型就失效。
 *
 * 留出比例 holdoutRatio：该比例的批次完全不参与训练。留出后自检 R@20 才是
 * 面对新候选的真实期望（实测 0.540，而非 0.670）。
 *
 * 方差来源（src/diag-variance.mjs 实测）：67% 来自 batch 而非 seed。
 * 「被留出的那批是否承载正类核心信号」决定掉多少——某高频 tag 在正例中出现
 * 34 次，留出它时 R@20 掉到 0.390；鸣潮只出现 5 次但与正例仅共享 2 个 tag，
 * 留出它掉到 0.360（该批本身就是弱负例）。所以按 batch 均匀抽，不挑批次。
 */
export function splitNegativesByBatch(negatives, { holdoutRatio = 0.25, seed = 1 } = {}) {
  const batches = [...new Set(negatives.map((n) => n.batch).filter(Boolean))];
  if (batches.length < 2) {
    // 没有 batch 信息时退回随机切分，至少保证有自检集
    const shuffled = [...negatives];
    let s = seed >>> 0;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0x100000000;
    };
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const cut = Math.max(1, Math.floor(shuffled.length * holdoutRatio));
    return { train: shuffled.slice(cut), held: shuffled.slice(0, cut), heldBatches: [] };
  }

  const shuffledBatches = [...batches];
  let s = seed >>> 0;
  const rnd = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
  for (let i = shuffledBatches.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffledBatches[i], shuffledBatches[j]] = [shuffledBatches[j], shuffledBatches[i]];
  }
  const cut = Math.max(1, Math.round(shuffledBatches.length * holdoutRatio));
  const heldBatches = shuffledBatches.slice(0, cut);
  const heldSet = new Set(heldBatches);
  return {
    train: negatives.filter((n) => !heldSet.has(n.batch)),
    held: negatives.filter((n) => heldSet.has(n.batch)),
    heldBatches,
  };
}
