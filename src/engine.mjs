// 本地 tag 检索引擎：TF-IDF + 余弦相似度。
// 百级到千级视频直接全库暴力排序，不需要 ANN。
// 依据见 docs/research.md：streaming VQ / RQ-VAE 在千级样本上过拟合且无收益。

const CJK = /[\u4e00-\u9fff]/;
const HASHTAG = /#([^\s#]+)/g;

/**
 * 索引时：hashtag 优先（抖音已切好词），desc 里再抽 #标签 和 ASCII 词。
 * 中文二元组只在查询时用——索引侧不产它，否则「章鱼」「抽象」这类
 * 跨词边界的假词会进画像，甚至被拿去搜抖音（见 docs/research.md 的教训）。
 */
export function tokenize({ desc = '', tags = [] }) {
  const out = [...tags];
  for (const m of desc.matchAll(HASHTAG)) out.push(m[1].toLowerCase());
  for (const w of desc.toLowerCase().match(/[a-z0-9_]{2,}/g) ?? []) out.push(w);
  return out;
}

/** 自由文本查询：补中文二元组和整段 CJK 串，让没写成 #标签 的查询也能命中。 */
export function tokenizeQuery({ desc = '', tags = [] }) {
  const out = tokenize({ desc, tags });
  const runs = desc.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const r of runs) out.push(r); // 整串：命中索引里的整词 tag
  const cjk = [...desc].filter((c) => CJK.test(c)).join('');
  for (let i = 0; i + 1 < cjk.length; i++) out.push(cjk.slice(i, i + 2));
  return out;
}

export function buildIndex(items) {
  const docs = items.map((it) => tokenize(it));
  const df = new Map();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const n = items.length || 1;
  // 稀有 tag 权重高，顺带压掉热门簇（论文里的「热度解耦」思路）
  const idf = (t) => Math.log((n + 1) / ((df.get(t) ?? 0) + 1)) + 1;

  const vectors = docs.map((d) => {
    const tf = new Map();
    for (const t of d) tf.set(t, (tf.get(t) ?? 0) + 1);
    const v = new Map();
    let norm = 0;
    for (const [t, c] of tf) {
      const w = (c / d.length) * idf(t);
      v.set(t, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [t, w] of v) v.set(t, w / norm);
    return v;
  });

  return { items, vectors, idf, df, n };
}

export function cosine(a, b) {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let s = 0;
  for (const [t, w] of small) {
    const o = big.get(t);
    if (o !== undefined) s += w * o;
  }
  return s;
}

/** 自由文本查询 → 归一化 TF-IDF 向量 */
export function queryVector(index, text) {
  const toks = tokenizeQuery({ desc: text, tags: [] });
  const v = new Map();
  let norm = 0;
  for (const t of toks) {
    if (!index.df.has(t)) continue; // 库里没见过的词不参与，避免生词白拿最高 idf
    const w = index.idf(t);
    v.set(t, (v.get(t) ?? 0) + w);
    norm += w * w;
  }
  norm = Math.sqrt(norm);
  if (!norm) return v;
  for (const [t, w] of v) v.set(t, w / norm);
  return v;
}

/** 画像 = 用户全部行为向量的质心（等价于 STCA 论文里「候选做 query、历史做 K/V」的退化形式） */
export function profileOf(index, itemIds = null) {
  const pick = itemIds ? new Set(itemIds) : null;
  const v = new Map();
  let count = 0;
  index.items.forEach((it, i) => {
    if (pick && !pick.has(it.aweme_id)) return;
    count++;
    for (const [t, w] of index.vectors[i]) v.set(t, (v.get(t) ?? 0) + w);
  });
  let norm = 0;
  for (const w of v.values()) norm += w * w;
  norm = Math.sqrt(norm);
  if (norm) for (const [t, w] of v) v.set(t, w / norm);
  return { vector: v, count };
}

/**
 * 按 tag 共现把行为聚成若干兴趣簇，每簇一个独立画像。
 *
 * 依据：HyFormer（arXiv 2601.12681）实测「多序列合并成一条会掉 AUC / 1.2% GMV」，
 * 异质兴趣压成单个向量会丢语义。用户的推荐 tab 里「<tagA>」「<tagB>」「<tagC>」「<tagD>」
 * 是彼此独立的兴趣面，不该平均成一个质心。
 *
 * 聚类分两步：先按 tag 频次贪心挑 k 个种子，再把每条历史行为软归属到它最像的簇
 * （允许重叠）。硬阈值聚类实测只覆盖 20/94 条历史，簇内排序列表只有 0-7 条，
 * 等于把大部分召回丢掉了——软归属保证每个簇都能覆盖全量历史。
 */
export function clusterProfiles(index, itemIds = null, { k = 4, minSize = 3 } = {}) {
  const pick = itemIds ? new Set(itemIds) : null;
  const idx = [];
  index.items.forEach((_, i) => {
    if (!pick || pick.has(index.items[i].aweme_id)) idx.push(i);
  });
  if (!idx.length) return [];

  // 贪心挑种子：每轮取剩余行为里最常见的 tag，已用过的 tag 不能再选
  const remaining = new Set(idx);
  const used = new Set();
  const seeds = [];
  while (seeds.length < k && remaining.size) {
    const freq = new Map();
    for (const i of remaining) {
      for (const t of index.items[i].tags) {
        if (!used.has(t)) freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    let seed = null;
    let best = 0;
    for (const [t, c] of freq) {
      if (c > best) { best = c; seed = t; }
    }
    if (!seed) break;
    const seedIdx = [...remaining].find((i) => index.items[i].tags.includes(seed));
    if (seedIdx === undefined) break;
    used.add(seed);
    seeds.push({ tag: seed, vec: index.vectors[seedIdx] });
    // 移除与该种子相似的行为，避免下一个种子挑到同一个兴趣面
    for (const i of [...remaining]) {
      if (cosine(index.vectors[seedIdx], index.vectors[i]) > 0.2) remaining.delete(i);
    }
  }
  if (!seeds.length) return [];

  // 软归属：每条历史归到最像的簇（余弦为 0 时归到第一个簇，保证全覆盖）
  const buckets = seeds.map(() => []);
  for (const i of idx) {
    let bestC = -1;
    let bestJ = 0;
    seeds.forEach((s, j) => {
      const c = cosine(s.vec, index.vectors[i]);
      if (c > bestC) { bestC = c; bestJ = j; }
    });
    buckets[bestJ].push(i);
  }

  const clusters = [];
  buckets.forEach((members, j) => {
    if (members.length < minSize) return;
    const v = new Map();
    for (const i of members) {
      for (const [t, w] of index.vectors[i]) v.set(t, (v.get(t) ?? 0) + w);
    }
    let norm = 0;
    for (const w of v.values()) norm += w * w;
    norm = Math.sqrt(norm);
    if (norm) for (const [t, w] of v) v.set(t, w / norm);
    clusters.push({
      vector: v,
      count: members.length,
      seed: seeds[j].tag,
      itemIds: members.map((i) => index.items[i].aweme_id),
    });
  });
  return clusters;
}

/**
 * k-means 聚类（余弦相似度 = 归一化向量上的欧氏距离单调变换）。
 * init='farthest'：第一个质心取最常见的 tag，其余取离已有质心最远的行为。
 * 相比贪心种子法，它不会让第一个簇吞掉大部分样本（实测贪心法第一簇占 80/94）。
 */
export function kmeansProfiles(index, itemIds = null, { k = 4, iters = 20, minSize = 3 } = {}) {
  const pick = itemIds ? new Set(itemIds) : null;
  const idx = [];
  index.items.forEach((_, i) => {
    if (!pick || pick.has(index.items[i].aweme_id)) idx.push(i);
  });
  if (!idx.length) return [];

  // 最远点初始化
  const freq = new Map();
  for (const i of idx) {
    for (const t of index.items[i].tags) freq.set(t, (freq.get(t) ?? 0) + 1);
  }
  let first = idx[0];
  let bestF = 0;
  for (const i of idx) {
    for (const t of index.items[i].tags) {
      if ((freq.get(t) ?? 0) > bestF) { bestF = freq.get(t); first = i; }
    }
  }
  const centroids = [new Map(index.vectors[first])];
  while (centroids.length < k) {
    let far = null;
    let farD = -1;
    for (const i of idx) {
      const sim = Math.max(...centroids.map((c) => cosine(c, index.vectors[i])));
      if (1 - sim > farD) { farD = 1 - sim; far = i; }
    }
    if (!far || farD <= 0) break;
    centroids.push(new Map(index.vectors[far]));
  }

  let assign = [];
  for (let it = 0; it < iters; it++) {
    assign = idx.map((i) => {
      let b = 0;
      let bc = -2;
      centroids.forEach((c, j) => {
        const s = cosine(c, index.vectors[i]);
        if (s > bc) { bc = s; b = j; }
      });
      return b;
    });
    const next = centroids.map(() => new Map());
    idx.forEach((i, n) => {
      for (const [t, w] of index.vectors[i]) {
        const m = next[assign[n]];
        m.set(t, (m.get(t) ?? 0) + w);
      }
    });
    for (const m of next) {
      let norm = 0;
      for (const w of m.values()) norm += w * w;
      norm = Math.sqrt(norm);
      if (norm) for (const [t, w] of m) m.set(t, w / norm);
    }
    centroids.splice(0, centroids.length, ...next);
  }

  const clusters = [];
  centroids.forEach((v, j) => {
    const members = idx.filter((_, n) => assign[n] === j);
    if (members.length < minSize) return;
    clusters.push({
      vector: v,
      count: members.length,
      seed: topTags({ vector: v }, 3).map((t) => t.tag).join('/'),
      itemIds: members.map((i) => index.items[i].aweme_id),
    });
  });
  return clusters;
}

/**
 * 多画像融合排序：每个簇独立打分，取候选在各簇上的最高分。
 * max 比 sum 更适合「多个独立兴趣面」——一条只命中单一兴趣的视频不该因为
 * 命中次数少而排后面，而同时命中多个兴趣的也不会被过度奖励。
 */
export function recommendMulti(index, profiles, k = 20, excludeIds = null, { agg = 'max' } = {}) {
  const best = new Map();
  for (const p of profiles) {
    const vec = p.vector ?? p;
    for (const r of rank(index, vec, Infinity, excludeIds)) {
      const prev = best.get(r.item.aweme_id);
      const next = agg === 'sum' ? (prev?.score ?? 0) + r.score : Math.max(prev?.score ?? 0, r.score);
      best.set(r.item.aweme_id, { score: next, item: r.item });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, k);
}

export function search(index, text, k = 20) {
  const q = queryVector(index, text);
  if (!q.size) return [];
  return rank(index, q, k);
}

export function recommend(index, profile, k = 20, excludeIds = null) {
  return rank(index, profile.vector ?? profile, k, excludeIds);
}

function rank(index, q, k, excludeIds = null) {
  const scored = [];
  index.items.forEach((it, i) => {
    if (excludeIds?.has(it.aweme_id)) return;
    const s = cosine(q, index.vectors[i]);
    if (s > 0) scored.push({ score: s, item: it });
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

/** 画像里权重最高的 tag，用于人读 */
export function topTags(profile, n = 20) {
  return [...(profile.vector ?? profile)]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([tag, weight]) => ({ tag, weight: Number(weight.toFixed(4)) }));
}
