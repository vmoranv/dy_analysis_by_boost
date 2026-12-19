import assert from 'node:assert/strict';
import { authorConcentration, buildPersona, consumptionShape, interestFacets, renderPersona } from '../src/persona.mjs';

const mk = (id, tags, extra = {}) => ({ aweme_id: id, desc: '', tags, author: `a${id}`, duration: 0, create_time: 0, digg_count: 0, ...extra });

// ---- interestFacets：按 tag 共现聚出兴趣面，不重叠且覆盖 ----
const items = [
  ...Array.from({ length: 10 }, (_, i) => mk(`g${i}`, ['taga', 'tagb'])),
  ...Array.from({ length: 6 }, (_, i) => mk(`c${i}`, ['cos', '原神'])),
  ...Array.from({ length: 3 }, (_, i) => mk(`n${i}`, ['钓鱼'])),
];
const facets = interestFacets(items, { minSize: 4 });
assert.ok(facets.length >= 2, `应聚出至少 2 个兴趣面，实际 ${facets.length}`);
const gal = facets.find((f) => f.name === 'taga');
assert.ok(gal, '应有 taga 兴趣面');
assert.equal(gal.size, 10);
assert.equal(gal.confidence, '中', '10 条应为「中」置信度');
// 兴趣面之间不重叠
const allIds = facets.flatMap((f) => f.awemeIds);
assert.equal(new Set(allIds).size, allIds.length, '兴趣面之间不得重叠');
// 置信度分档
const big = interestFacets(Array.from({ length: 20 }, (_, i) => mk(`b${i}`, ['x', 'y'])), { minSize: 4 });
assert.equal(big[0].confidence, '强', '20 条应为「强」');

// 空输入
assert.deepEqual(interestFacets([]), []);
assert.deepEqual(interestFacets([mk('s', ['only'])]), [], '样本太少聚不出面');

// ---- consumptionShape：时长分桶 ----
const shape = consumptionShape([
  mk('a', [], { duration: 5000 }),
  mk('b', [], { duration: 20000 }),
  mk('c', [], { duration: 45000 }),
  mk('d', [], { duration: 120000 }),
  mk('e', []), // 无时长不应计入
]);
assert.equal(shape.duration.buckets['短(<10s)'], 1);
assert.equal(shape.duration.buckets['中(10-30s)'], 1);
assert.equal(shape.duration.buckets['长(30-60s)'], 1);
assert.equal(shape.duration.buckets['超长(>60s)'], 1);
assert.equal(shape.duration.p50, 45, '4 个样本 p50 取索引 floor(4*0.5)=2 → 45s');
assert.equal(shape.duration.p25, 20, 'p25 取索引 floor(4*0.25)=1 → 20s');
assert.equal(shape.duration.p75, 120);
assert.equal(consumptionShape([]).duration, null, '空输入应返回 null 而非崩');

// 无时长的全 null
assert.equal(consumptionShape([mk('x', [])]).duration, null);

// ---- authorConcentration：追 UP 主 vs 刷推荐流 ----
const loyal = Array.from({ length: 10 }, (_, i) => ({ ...mk(`l${i}`, []), author: 'same' }));
const ac = authorConcentration(loyal);
assert.equal(ac.uniqueAuthors, 1);
assert.equal(ac.repeatAuthors, 1);
assert.ok(ac.concentration < 0.2, '单一作者应低集中度比值');

const feed = Array.from({ length: 10 }, (_, i) => ({ ...mk(`f${i}`, []), author: `u${i}` }));
const fc = authorConcentration(feed);
assert.equal(fc.uniqueAuthors, 10);
assert.equal(fc.repeatAuthors, 0);
assert.equal(fc.concentration, 1, '一人一条应比值为 1');

// ---- buildPersona + renderPersona ----
const p = buildPersona(items);
assert.equal(p.sampleSize, items.length);
assert.equal(p.withTags, items.length);
assert.ok(p.tagVocabulary > 0);
assert.ok(Array.isArray(p.topTags) && p.topTags.length > 0);
assert.ok(p.topTags.every((t) => 'count' in t), 'topTags 应带出现次数');

const text = renderPersona(p);
assert.ok(text.includes('用户画像'), '应含标题');
assert.ok(text.includes('核心兴趣 tag'), '应含核心 tag 段');
assert.ok(text.includes('兴趣面'), '应含兴趣面段');
assert.ok(text.includes('作者集中度'), '应含作者段');
assert.ok(!text.includes('undefined'), '不应出现 undefined');
assert.ok(!text.includes('NaN'), '不应出现 NaN');

// 空数据的 render 不崩
const emptyText = renderPersona(buildPersona([]));
assert.ok(emptyText.includes('用户画像'));
assert.ok(!emptyText.includes('NaN'));

// 只出现 1 次的 tag 应被标注为弱证据
const sparse = [mk('1', ['solo']), mk('2', ['solo2']), mk('3', ['solo3'])];
const sp = buildPersona(sparse, { topN: 10 });
assert.equal(sp.singletonTags, 3);
assert.ok(renderPersona(sp).includes('证据弱'), '只出现 1 次的 tag 应标注证据弱');

console.log('persona ok');
