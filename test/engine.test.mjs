import assert from 'node:assert/strict';
import { buildIndex, clusterProfiles, cosine, kmeansProfiles, profileOf, queryVector, recommend, recommendMulti, search, tokenize, tokenizeQuery, topTags } from '../src/engine.mjs';

const items = [
  { aweme_id: '1', desc: 'taga 剪辑 #taga #tagb', tags: ['taga', 'tagb'] },
  { aweme_id: '2', desc: 'taga 推荐 #taga', tags: ['taga'] },
  { aweme_id: '3', desc: '红烧肉做法 #美食 #做饭', tags: ['美食', '做饭'] },
  { aweme_id: '4', desc: '健身训练 #健身', tags: ['健身'] },
  { aweme_id: '5', desc: '红烧肉进阶做法 #做饭', tags: ['做饭'] },
];

const index = buildIndex(items);

// 归一化：每个向量模长为 1
for (const v of index.vectors) {
  let n = 0;
  for (const w of v.values()) n += w * w;
  assert.ok(Math.abs(Math.sqrt(n) - 1) < 1e-9, '向量未归一化');
}

// 自己和自己最像
for (let i = 0; i < items.length; i++) {
  assert.ok(Math.abs(cosine(index.vectors[i], index.vectors[i]) - 1) < 1e-9);
}

// 索引侧只出 hashtag / #标签 / ASCII 词；中文二元组只在查询侧
const t = tokenize({ desc: 'taga 剪辑 #tagb', tags: ['taga'] });
assert.ok(t.includes('taga'));
assert.ok(t.includes('tagb'), '应从 desc 的 #标签 里抽出');
assert.ok(!t.includes('剪辑'), '索引侧不应产中文二元组');
assert.ok(tokenizeQuery({ desc: 'taga 剪辑' }).includes('剪辑'), '查询侧应产中文二元组');

// 查询命中：taga 相关排前，健身不出现
const hits = search(index, 'taga tagb', 10);
assert.ok(hits.length >= 2);
assert.deepEqual(hits.slice(0, 2).map((h) => h.item.aweme_id).sort(), ['1', '2']);
assert.ok(!hits.some((h) => h.item.aweme_id === '4'), '无关视频不应命中');

// 整词 tag 能精确命中：查询侧补的中文二元组不在索引里，但整词本身能命中
const exact = search(index, 'tagb', 10);
assert.ok(exact.some((h) => h.item.aweme_id === '1'), '应命中带 #tagb 的视频');
assert.ok(exact[0].score > 0.5, '整词命中分数应明显');

// 稀有 tag 权重高于高频 tag（热度解耦）
assert.ok(index.idf('taga') < index.idf('健身'), '高频 tag 的 idf 应更低');

// 库外生词不参与查询（否则白拿最高 idf）
const q = queryVector(index, '完全没见过的词zzzz');
assert.equal(q.size, 0);
assert.deepEqual(search(index, '完全没见过的词zzzz', 10), []);

// 画像是历史质心；推荐要排除已知视频
const profile = profileOf(index, ['1', '2']);
const recs = recommend(index, profile, 5, new Set(['1', '2']));
assert.ok(!recs.some((r) => r.item.aweme_id === '1' || r.item.aweme_id === '2'), '应排除已知视频');
// 剩余候选与 taga 画像零交集，返回空是对的
assert.deepEqual(recs, [], '零交集不应返回结果');

// 有交集时能召回：把美食也放进历史，剩下的 5 号带「做饭」
const mixed = profileOf(index, ['1', '2', '3']);
const recs2 = recommend(index, mixed, 5, new Set(['1', '2', '3']));
assert.equal(recs2.length, 1);
assert.equal(recs2[0].item.aweme_id, '5');

// topTags 按权重降序
const tags = topTags(profile, 10);
for (let i = 1; i < tags.length; i++) assert.ok(tags[i - 1].weight >= tags[i].weight);

// 空库不炸
const empty = buildIndex([]);
assert.equal(profileOf(empty).count, 0);
assert.deepEqual(search(empty, 'taga', 5), []);
assert.deepEqual(clusterProfiles(empty), []);
assert.deepEqual(kmeansProfiles(empty), []);
assert.deepEqual(recommendMulti(empty, [], 5), []);

// 多兴趣簇：两个不相交的兴趣面应各自成簇，且簇覆盖全部历史
const multi = [
  ...Array.from({ length: 8 }, (_, i) => ({ aweme_id: `g${i}`, desc: 'taga tagb', tags: ['taga', 'tagb'] })),
  ...Array.from({ length: 8 }, (_, i) => ({ aweme_id: `c${i}`, desc: '红烧肉 美食', tags: ['美食', '做饭'] })),
];
const mIndex = buildIndex(multi);
const allIds = multi.map((m) => m.aweme_id);
for (const fn of [clusterProfiles, kmeansProfiles]) {
  const cs = fn(mIndex, allIds, { k: 2 });
  assert.ok(cs.length >= 2, `${fn.name} 应聚出至少 2 个簇，实际 ${cs.length}`);
  const covered = new Set(cs.flatMap((c) => c.itemIds));
  assert.ok(covered.size >= allIds.length - 2, `${fn.name} 应覆盖几乎全部历史，实际 ${covered.size}/${allIds.length}`);
  for (const c of cs) {
    let norm = 0;
    for (const w of c.vector.values()) norm += w * w;
    assert.ok(Math.abs(Math.sqrt(norm) - 1) < 1e-9, '簇质心应归一化');
  }
}

// recommendMulti 的 max 融合：候选取各簇最高分，不因只命中一个簇而排后面
const fused = recommendMulti(mIndex, kmeansProfiles(mIndex, allIds, { k: 2 }), 5);
assert.ok(fused.length > 0);
for (let i = 1; i < fused.length; i++) assert.ok(fused[i - 1].score >= fused[i].score);

// 排除集对 recommendMulti 同样生效
const excl = new Set(allIds);
assert.deepEqual(recommendMulti(mIndex, kmeansProfiles(mIndex, allIds, { k: 2 }), 5, excl), []);

console.log('engine ok');
