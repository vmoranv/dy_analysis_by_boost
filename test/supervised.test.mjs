import assert from 'node:assert/strict';
import { splitNegativesByBatch, supervisedRank, supervisedScores, topFeatures } from '../src/supervised.mjs';

const pos = Array.from({ length: 30 }, (_, i) => ({
  aweme_id: `p${i}`,
  desc: `taga tagb 视觉小说 第${i}集`,
  tags: ['taga', 'tagb'],
}));
const neg = Array.from({ length: 60 }, (_, i) => ({
  aweme_id: `n${i}`,
  desc: `红烧肉 家常菜 做法 ${i}`,
  tags: ['美食', '做饭'],
}));
const cand = [...pos.slice(0, 10), ...neg.slice(0, 30)];

// 分数：正类候选应整体高于负类候选
const scores = supervisedScores(pos, neg, cand);
const posScores = scores.slice(0, 10);
const negScores = scores.slice(10);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
assert.ok(mean(posScores) > mean(negScores), '正类候选平均分应高于负类');

// 排序：10 条正例应全部排在 30 条负例之前
const order = supervisedRank(pos, neg, cand);
const ranked = order.map((i) => cand[i].aweme_id);
const posRank = ranked.map((id, i) => (id.startsWith('p') ? i : -1)).filter((i) => i >= 0);
assert.ok(Math.max(...posRank) < 10, `正例应全部进 top10，最差排名 ${Math.max(...posRank)}`);

// 分数有限，不是 NaN
for (const s of scores) assert.ok(Number.isFinite(s), '分数应为有限数');

// topFeatures：正类特征（taga/tagb）权重为正，负类（红烧/美食）为负。
// 注意只查 top40 会被「第N集」这类高频但无判别力的特征占满，
// 所以按特征子串在更大的列表里找。
const feats = topFeatures(pos, neg, 400);
const find = (sub) => feats.find((f) => f.feature.includes(sub));
assert.ok(find('taga')?.weight > 0, 'taga 特征应正权重');
assert.ok(find('tagb')?.weight > 0, 'tagb 特征应正权重');
assert.ok(find('红烧')?.weight < 0, '红烧肉特征应负权重');
assert.ok(find('美食')?.weight < 0, '美食特征应负权重');

// minDf 过滤掉只出现一次的特征（序号类噪声）
const rare = topFeatures(pos, neg, 5, { minDf: 30 });
assert.ok(!rare.some((f) => /第\d+集|^\d+集/.test(f.feature)), `minDf 应滤掉序号噪声，实际 ${JSON.stringify(rare.slice(0, 3))}`);

// 空输入不炸
assert.deepEqual(supervisedScores([], [], []), []);
assert.deepEqual(supervisedRank([], [], []), []);

// 只有正类没有负类：不炸（无法区分但不该抛）
const only = supervisedScores(pos, [], pos.slice(0, 3));
assert.equal(only.length, 3);
assert.ok(only.every(Number.isFinite));

console.log('supervised ok');

// ---- splitNegativesByBatch：按批留出，批次必须严格不相交 ----
const batched = [
  ...Array.from({ length: 10 }, (_, i) => ({ aweme_id: `a${i}`, desc: 'a', tags: ['a'], batch: 'batchA' })),
  ...Array.from({ length: 10 }, (_, i) => ({ aweme_id: `b${i}`, desc: 'b', tags: ['b'], batch: 'batchB' })),
  ...Array.from({ length: 10 }, (_, i) => ({ aweme_id: `c${i}`, desc: 'c', tags: ['c'], batch: 'batchC' })),
  ...Array.from({ length: 10 }, (_, i) => ({ aweme_id: `d${i}`, desc: 'd', tags: ['d'], batch: 'batchD' })),
];

const sp = splitNegativesByBatch(batched, { holdoutRatio: 0.25, seed: 1 });
// 4 批 × 0.25 → 留 1 批
assert.equal(sp.heldBatches.length, 1, '应留出 1 个批次');
assert.equal(sp.held.length, 10);
assert.equal(sp.train.length, 30);
const heldSet = new Set(sp.heldBatches);
for (const n of sp.held) assert.ok(heldSet.has(n.batch), '留出集必须全在留出批次里');
for (const n of sp.train) assert.ok(!heldSet.has(n.batch), '训练集不得含留出批次');
assert.equal(new Set([...sp.train, ...sp.held].map((n) => n.aweme_id)).size, 40, '必须无重叠且覆盖全集');

// 同 seed 可复现
assert.deepEqual(splitNegativesByBatch(batched, { seed: 1 }).heldBatches, sp.heldBatches);

// 留出比例变化：0.5 → 留 2 批
const sp2 = splitNegativesByBatch(batched, { holdoutRatio: 0.5, seed: 1 });
assert.equal(sp2.heldBatches.length, 2);

// 没有 batch 字段时退回随机切分，但仍要有自检集
const noBatch = batched.map(({ batch, ...rest }) => rest);
const sp3 = splitNegativesByBatch(noBatch, { holdoutRatio: 0.25, seed: 1 });
assert.ok(sp3.held.length > 0 && sp3.train.length > 0, '无 batch 时也要有自检集');
assert.deepEqual(sp3.heldBatches, []);
assert.equal(new Set([...sp3.train, ...sp3.held].map((n) => n.aweme_id)).size, 40);

// 空输入
const empty = splitNegativesByBatch([], { holdoutRatio: 0.25 });
assert.equal(empty.train.length + empty.held.length, 0);

console.log('splitNegativesByBatch ok');
