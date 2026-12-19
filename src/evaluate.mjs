// 时间留一评估：留出 N 条正例当 ground truth，其余建画像，
// 在「自己池 + 外部负例池」上全库排序，算 Recall@K / NDCG@K。
// 只在自己池内排序测的是同质性，不是推荐质量，所以负例必须来自池外。
import { buildIndex, clusterProfiles, kmeansProfiles, profileOf, recommend, recommendMulti } from './engine.mjs';

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/**
 * 切分必须由 evaluate 和 randomBaseline 共用，否则两者对着不同的正例算，基线无意义。
 * split='time'：按抓取顺序取最后 N 条。推荐 tab 不是时间序列而是抖音一次排序的结果，
 *   末尾常是长尾杂项（实测：最后 20 条是马戏表演/欧乐堡/蜡笔小新，与主体无关）。
 * split='random'：随机留出，更接近「该用户还喜欢什么」。
 */
export function splitPositives(positives, { holdout = 20, split = 'time', seed = 1 } = {}) {
  if (split === 'random') {
    const idx = positives.map((_, i) => i);
    const rnd = lcg(seed);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    return {
      truth: idx.slice(0, holdout).map((i) => positives[i]),
      history: idx.slice(holdout).map((i) => positives[i]),
    };
  }
  return {
    history: positives.slice(0, positives.length - holdout),
    truth: positives.slice(positives.length - holdout),
  };
}

function metricsAt(truthIds, top, ks) {
  const metrics = {};
  for (const k of ks) {
    const slice = top.slice(0, k);
    let hit = 0;
    let dcg = 0;
    slice.forEach((it, i) => {
      if (!truthIds.has(it.aweme_id)) return;
      hit++;
      dcg += 1 / Math.log2(i + 2);
    });
    const idcg = Array.from({ length: Math.min(truthIds.size, k) }, (_, i) => 1 / Math.log2(i + 2))
      .reduce((a, b) => a + b, 0);
    metrics[`recall@${k}`] = Number((hit / truthIds.size).toFixed(4));
    metrics[`ndcg@${k}`] = Number((dcg / idcg).toFixed(4));
  }
  return metrics;
}

/**
 * mode='single'：单个质心画像（现状）。
 * mode='multi'：按 tag 共现聚成多个兴趣簇，每簇独立打分再融合。
 *   依据 HyFormer「多序列合并会掉点」——异质兴趣不该压成一个向量。
 */
export function evaluate(positives, negatives, { holdout = 20, ks = [10, 20, 50], split = 'time', seed = 1, mode = 'single', clusters = 4, agg = 'max' } = {}) {
  const { history, truth } = splitPositives(positives, { holdout, split, seed });
  if (!history.length || !truth.length) throw new Error('样本太少，无法评估');

  const pool = [...positives, ...negatives];
  const index = buildIndex(pool);
  const historyIds = history.map((p) => p.aweme_id);
  const exclude = new Set(historyIds);
  const maxK = Math.max(...ks);

  let ranked;
  let profileCount = 1;
  if (mode === 'multi' || mode === 'kmeans') {
    const profiles =
      mode === 'kmeans'
        ? kmeansProfiles(index, historyIds, { k: clusters })
        : clusterProfiles(index, historyIds, { k: clusters });
    // 聚不出簇（样本太少）时退回单画像
    profileCount = Math.max(1, profiles.length);
    ranked = profiles.length
      ? recommendMulti(index, profiles, maxK, exclude, { agg })
      : recommend(index, profileOf(index, historyIds), maxK, exclude);
  } else {
    ranked = recommend(index, profileOf(index, historyIds), maxK, exclude);
  }

  return {
    poolSize: pool.length,
    historySize: history.length,
    truthSize: truth.length,
    negativeSize: negatives.length,
    split,
    mode,
    profileCount,
    metrics: metricsAt(new Set(truth.map((t) => t.aweme_id)), ranked.map((r) => r.item), ks),
  };
}

/**
 * 随机基线：同池、同切分、同 K，但随机打乱排序。
 * 真实指标必须明显高于它，否则说明引擎只是碰巧蒙对（tag 空间太粗、池子太好分）。
 */
export function randomBaseline(positives, negatives, { holdout = 20, ks = [10, 20, 50], seed = 1, split = 'time' } = {}) {
  const { history, truth } = splitPositives(positives, { holdout, split, seed });
  const pool = [...positives, ...negatives];
  const exclude = new Set(history.map((p) => p.aweme_id));
  const candidates = pool.filter((p) => !exclude.has(p.aweme_id));

  const rnd = lcg(seed ^ 0x9e3779b9);
  const shuffled = [...candidates];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return {
    poolSize: pool.length,
    truthSize: truth.length,
    split,
    metrics: metricsAt(new Set(truth.map((t) => t.aweme_id)), shuffled, ks),
  };
}
