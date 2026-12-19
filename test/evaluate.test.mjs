import assert from 'node:assert/strict';
import { evaluate, randomBaseline, splitPositives } from '../src/evaluate.mjs';
import { normalize } from '../src/fetch.mjs';

// normalize 丢掉深层字段，只留扁平结构
const n = normalize({
  aweme_id: '9',
  desc: 'x',
  text_extra: [{ hashtag_name: 'a' }, { hashtag_name: '' }, {}],
  author: { nickname: 'n', sec_uid: 's' },
  video: { duration: 100 },
  statistics: { digg_count: 5, play_count: 7 },
  // 下面这些是原始响应里的大字段，必须被丢掉
  video_big: { bit_rate: [1, 2, 3] },
  author_big: { avatar_thumb: {} },
});
assert.deepEqual(n.tags, ['a']);
assert.equal(n.duration, 100);
assert.equal(n.author, 'n');
assert.ok(!('video' in n) && !('text_extra' in n));

// normalize 对缺字段不炸
const bare = normalize({ aweme_id: '1' });
assert.deepEqual(bare.tags, []);
assert.equal(bare.desc, '');

// 评估：正例彼此同质、负例完全不同 → 应该高分
const pos = Array.from({ length: 60 }, (_, i) => ({
  aweme_id: `p${i}`,
  desc: `taga tagb ${i}`,
  tags: ['taga', 'tagb'],
}));
const neg = Array.from({ length: 200 }, (_, i) => ({
  aweme_id: `n${i}`,
  desc: `红烧肉 美食 ${i}`,
  tags: ['美食', '做饭'],
}));
const good = evaluate(pos, neg, { holdout: 20, ks: [10, 20] });
assert.equal(good.truthSize, 20);
assert.ok(good.metrics['recall@20'] > 0.9, `同质正例应高分，实际 ${good.metrics['recall@20']}`);

// 评估：正例完全随机无共性 → 应该低分
const rnd = Array.from({ length: 60 }, (_, i) => ({
  aweme_id: `r${i}`,
  desc: `词${i}`,
  tags: [`标签${i}`],
}));
const bad = evaluate(rnd, neg, { holdout: 20, ks: [10, 20] });
assert.ok(bad.metrics['recall@20'] < good.metrics['recall@20'], '无共性正例应更低分');

// 样本太少要报错，而不是静默出 0
assert.throws(() => evaluate(pos.slice(0, 5), neg, { holdout: 20 }));

// 随机基线：同质正例下应明显低于真实引擎；无共性正例下应与引擎差不多
const rndGood = randomBaseline(pos, neg, { holdout: 20, ks: [10, 20] });
assert.ok(rndGood.metrics['recall@20'] < good.metrics['recall@20'], '随机基线应低于引擎');
assert.ok(rndGood.metrics['recall@20'] > 0, '随机基线不该是 0（池里有正例）');

// 随机基线可复现：同 seed 同结果，不同 seed 不同结果
assert.deepEqual(randomBaseline(pos, neg, { seed: 7 }).metrics, randomBaseline(pos, neg, { seed: 7 }).metrics);
assert.notDeepEqual(randomBaseline(pos, neg, { seed: 1 }).metrics, randomBaseline(pos, neg, { seed: 2 }).metrics);

// 切分由两者共用：同一 seed 下 evaluate 与 baseline 的正例集合必须一致
const sp = splitPositives(pos, { holdout: 20, split: 'random', seed: 3 });
assert.equal(sp.truth.length, 20);
assert.equal(sp.history.length, pos.length - 20);
assert.equal(new Set([...sp.truth, ...sp.history]).size, pos.length, '切分必须无重叠且覆盖全集');
assert.deepEqual(splitPositives(pos, { holdout: 20, split: 'random', seed: 3 }).truth, sp.truth);

// random 切分下引擎仍应高于随机基线
const rReal = evaluate(pos, neg, { holdout: 20, ks: [10, 20], split: 'random', seed: 3 });
const rBase = randomBaseline(pos, neg, { holdout: 20, ks: [10, 20], split: 'random', seed: 3 });
assert.equal(rReal.truthSize, rBase.truthSize, '两者必须对同一批正例');
assert.ok(rReal.metrics['recall@20'] > rBase.metrics['recall@20'], 'random 切分下引擎应高于基线');

console.log('evaluate ok');
