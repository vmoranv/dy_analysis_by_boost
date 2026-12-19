// 用户画像：从推荐 tab 的 114 条视频里抽出可读的语义层。
//
// 刻意不用 char ngram 特征——实测 topFeatures 出来的全是 "为什么我和女" "聊天没有对"
// 这类句子片段，人读不了。画像要的是 tag 层面的统计量。
//
// 画像的每一项都标注「证据强度」，避免把噪声当结论：
//   - tag 权重：TF-IDF 质心，稀有 tag 权重高（顺带压掉热门簇）
//   - 兴趣面：按 tag 共现聚类，每簇给 top tag 和占比
//   - 置信度：样本量 + tag 出现次数决定，低于阈值标「弱」
import { buildIndex, profileOf, topTags } from './engine.mjs';

const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(0)}%` : '—');
const sec = (ms) => (ms / 1000).toFixed(1);

/** 兴趣面：贪心按 tag 频次挑种子，软归属覆盖全量。kmeans 在同质数据上只出 1 个簇。 */
export function interestFacets(items, { maxFacets = 8, minSize = 4 } = {}) {
  const tagCount = new Map();
  for (const it of items) for (const t of it.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);

  const remaining = new Set(items.map((_, i) => i));
  const used = new Set();
  const facets = [];

  while (facets.length < maxFacets && remaining.size >= minSize) {
    const freq = new Map();
    for (const i of remaining) {
      for (const t of items[i].tags) {
        if (!used.has(t)) freq.set(t, (freq.get(t) ?? 0) + 1);
      }
    }
    let seed = null;
    let best = 0;
    for (const [t, c] of freq) {
      if (c > best) { best = c; seed = t; }
    }
    if (!seed || best < 2) break;

    // 软归属：含该种子 tag 或与种子成员共享 tag 的都算进来
    const members = [];
    const seedTags = new Set();
    for (const i of remaining) {
      if (items[i].tags.includes(seed)) {
        members.push(i);
        items[i].tags.forEach((t) => seedTags.add(t));
      }
    }
    if (members.length < minSize) {
      used.add(seed);
      continue;
    }
    for (const i of [...remaining]) {
      if (members.includes(i)) continue;
      const shared = items[i].tags.filter((t) => seedTags.has(t)).length;
      if (shared >= 2) members.push(i);
    }

    const tagFreq = new Map();
    for (const i of members) {
      for (const t of items[i].tags) tagFreq.set(t, (tagFreq.get(t) ?? 0) + 1);
    }
    members.forEach((i) => remaining.delete(i));
    used.add(seed);
    for (const t of seedTags) if ((tagCount.get(t) ?? 0) >= 3) used.add(t);

    facets.push({
      name: seed,
      size: members.length,
      share: members.length / items.length,
      topTags: [...tagFreq].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t, c]) => ({ tag: t, count: c })),
      awemeIds: members.map((i) => items[i].aweme_id),
      confidence: members.length >= 15 ? '强' : members.length >= 8 ? '中' : '弱',
    });
  }
  return facets.sort((a, b) => b.size - a.size);
}

/** 消费形态：时长 / 互动 / 时段分布 */
export function consumptionShape(items) {
  const withDur = items.filter((x) => x.duration > 0).map((x) => x.duration / 1000).sort((a, b) => a - b);
  const q = (arr, p) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * p))] : 0);
  const diggs = items.map((x) => x.digg_count).filter(Boolean).sort((a, b) => a - b);

  const bucket = { '短(<10s)': 0, '中(10-30s)': 0, '长(30-60s)': 0, '超长(>60s)': 0 };
  for (const s of withDur) {
    if (s < 10) bucket['短(<10s)']++;
    else if (s < 30) bucket['中(10-30s)']++;
    else if (s < 60) bucket['长(30-60s)']++;
    else bucket['超长(>60s)']++;
  }

  const byYear = {};
  for (const it of items) {
    if (!it.create_time) continue;
    const y = new Date(it.create_time * 1000).getFullYear();
    byYear[y] = (byYear[y] ?? 0) + 1;
  }

  return {
    duration: withDur.length
      ? { p25: q(withDur, 0.25), p50: q(withDur, 0.5), p75: q(withDur, 0.75), max: withDur[withDur.length - 1], buckets: bucket }
      : null,
    engagement: diggs.length ? { p25: q(diggs, 0.25), p50: q(diggs, 0.5), p75: q(diggs, 0.75), max: diggs[diggs.length - 1] } : null,
    contentYear: byYear,
  };
}

/** 作者集中度：区分「追特定 UP 主」和「刷推荐流」 */
export function authorConcentration(items, topN = 8) {
  const cnt = new Map();
  for (const it of items) {
    if (!it.author) continue;
    cnt.set(it.author, (cnt.get(it.author) ?? 0) + 1);
  }
  const sorted = [...cnt].sort((a, b) => b[1] - a[1]);
  const repeat = sorted.filter(([, c]) => c >= 2);
  return {
    uniqueAuthors: sorted.length,
    repeatAuthors: repeat.length,
    topAuthors: sorted.slice(0, topN).map(([name, count]) => ({ name, count })),
    // 单一作者占比过高说明是追 UP 主；接近 1:1 说明是刷推荐流。空输入返回 0 而非 NaN
    concentration: items.length ? sorted.length / items.length : 0,
  };
}

/** 完整画像 */
export function buildPersona(items, { topN = 25 } = {}) {
  const index = buildIndex(items);
  const profile = profileOf(index);
  const tags = topTags(profile, topN);
  const tagCount = new Map();
  for (const it of items) for (const t of it.tags) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);

  return {
    sampleSize: items.length,
    withTags: items.filter((x) => x.tags.length).length,
    tagVocabulary: tagCount.size,
    singletonTags: [...tagCount.values()].filter((c) => c === 1).length,
    topTags: tags.map((t) => ({ ...t, count: tagCount.get(t.tag) ?? 0 })),
    facets: interestFacets(items),
    shape: consumptionShape(items),
    authors: authorConcentration(items),
    profile,
    index,
  };
}

/** 人读输出 */
export function renderPersona(p) {
  const L = [];
  L.push(`=== 用户画像（样本 ${p.sampleSize} 条视频）===`);
  L.push('');
  L.push(`【tag 词表】${p.tagVocabulary} 个不同 tag，其中 ${p.singletonTags} 个只出现 1 次（${pct(p.singletonTags, p.tagVocabulary)}）`);
  L.push(`【有 tag 的视频】${p.withTags}/${p.sampleSize}`);
  L.push('');
  L.push('【核心兴趣 tag】（TF-IDF 权重，稀有 tag 权重高）');
  const shown = p.topTags.filter((t) => t.count >= 2).slice(0, 15);
  for (const t of shown) L.push(`  ${t.weight.toFixed(4)}  ${t.tag}  (出现 ${t.count} 次)`);
  if (shown.length < p.topTags.length) {
    const weak = p.topTags.filter((t) => t.count === 1).length;
    if (weak) L.push(`  …另有 ${weak} 个只出现 1 次的 tag，权重高但证据弱，未列出`);
  }
  L.push('');
  L.push('【兴趣面】（按 tag 共现聚类）');
  for (const f of p.facets) {
    L.push(`  ${f.name}  ${f.size} 条 (${pct(f.size, p.sampleSize)})  置信度:${f.confidence}`);
    L.push(`    ${f.topTags.slice(0, 6).map((t) => `${t.tag}×${t.count}`).join(' ')}`);
  }
  if (!p.facets.length) L.push('  （样本同质，聚不出兴趣面）');
  L.push('');
  if (p.shape.duration) {
    const d = p.shape.duration;
    L.push('【消费形态】');
    L.push(`  时长: p25=${sec(d.p25 * 1000)}s  p50=${sec(d.p50 * 1000)}s  p75=${sec(d.p75 * 1000)}s  最长=${sec(d.max * 1000)}s`);
    const total = Object.values(d.buckets).reduce((a, b) => a + b, 0);
    L.push(`  分布: ${Object.entries(d.buckets).map(([k, v]) => `${k} ${v}(${pct(v, total)})`).join('  ')}`);
    if (p.shape.engagement) {
      const e = p.shape.engagement;
      L.push(`  点赞: p25=${e.p25}  p50=${e.p50}  p75=${e.p75}  最高=${e.max}`);
    }
    const years = Object.entries(p.shape.contentYear).sort((a, b) => a[0] - b[0]);
    if (years.length) L.push(`  内容年份: ${years.map(([y, c]) => `${y}年${c}条`).join(' ')}`);
  }
  L.push('');
  L.push('【作者集中度】');
  L.push(`  ${p.authors.uniqueAuthors} 个作者 / ${p.sampleSize} 条视频（比值 ${p.authors.concentration.toFixed(2)}，接近 1 = 刷推荐流而非追 UP 主）`);
  L.push(`  重复出现的作者: ${p.authors.repeatAuthors} 个`);
  if (p.authors.topAuthors.length) {
    L.push(`  ${p.authors.topAuthors.filter((a) => a.count >= 2).map((a) => `${a.name}×${a.count}`).join('  ') || '（无重复作者）'}`);
  }
  return L.join('\n');
}
