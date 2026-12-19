// 按批留出的泛化评估：训练用一批负例，评估用「没见过的另一批」。
//
// 这是之前所有评估都缺的一环。同一批负例既训练又评估时，分类器学到的是
// 「有没有这批视频的引流话术」而不是「内容合不合口味」，指标严重虚高：
//   char ngram + LR  R@20: 见过 0.810 → 没见过 0.280
//   SupCon 微调      R@20: 见过 0.750 → 没见过 0.100
//
// 这里用 batch 字段（负例来自哪个搜索词）做分组留出，轮流当评估批。
import { evaluate, splitPositives } from './evaluate.mjs';
import { buildIndex, profileOf, recommend } from './engine.mjs';
import { supervisedRank } from './supervised.mjs';
import { config, dataDir } from './config.mjs';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const rest = process.argv.slice(2);
const flags = Object.fromEntries(
  rest
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, v] = a.slice(2).split('=');
      return [k, v ?? true];
    }),
);
const secUid = rest.filter((a) => !a.startsWith('--'))[0] ?? config.secUid;

const posFile = join(dataDir, `${secUid}.json`);
const negFile = join(dataDir, `negatives-batched-${secUid}.json`);
if (!existsSync(posFile)) throw new Error(`先跑 fetch：${posFile} 不存在`);
if (!existsSync(negFile)) throw new Error(`先跑 negatives-batched：${negFile} 不存在`);

const positives = JSON.parse(readFileSync(posFile, 'utf8')).items;
const negAll = JSON.parse(readFileSync(negFile, 'utf8')).items;

// 只留同域难负例（与正例共享 tag）。异域负例区分不出模型能力，见 docs/research.md §5.5
const posTags = new Set(positives.flatMap((p) => p.tags));
const negHard = negAll.filter((n) => n.tags.some((t) => posTags.has(t)));
const batches = [...new Set(negHard.map((n) => n.batch))].sort();

const KS = [10, 20, 50];
const HOLDOUT = Number(flags.holdout ?? 20);
const SEEDS = [1, 2, 3, 4, 5];

console.log(`正例 ${positives.length} 条`);
console.log(`难负例 ${negHard.length} 条（总 ${negAll.length}，异域 ${negAll.length - negHard.length} 条已剔除）`);
console.log(`批次 ${batches.length} 个: ${batches.join(', ')}\n`);

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function metrics(truthIds, ranked) {
  const out = {};
  for (const k of KS) {
    const top = ranked.slice(0, k);
    let hit = 0;
    let dcg = 0;
    top.forEach((id, i) => {
      if (!truthIds.has(id)) return;
      hit++;
      dcg += 1 / Math.log2(i + 2);
    });
    const idcg = Array.from({ length: Math.min(truthIds.size, k) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0);
    out[`R@${k}`] = hit / truthIds.size;
    out[`N@${k}`] = idcg ? dcg / idcg : 0;
  }
  return out;
}

/**
 * 评估候选池固定为「truth + 全部难负例」，训练集按 batch 排除评估批。
 *
 * 关键：候选池必须固定。早先版本让评估池只含被留出的那一批（20 条），
 * 池子比模式 A（198 条）小得多，两个模式的数字就不可比了
 * （实测质心模式 B 0.381 反而高于模式 A 0.050，就是池子变小导致的）。
 * 固定池子后，唯一变量才是「训练时见没见过这批负例」。
 */
function runVariant(history, truth, trainNeg) {
  const truthIds = new Set(truth.map((t) => t.aweme_id));
  const cand = [...truth, ...negHard];
  const res = { lr: null, centroid: null };

  // 1. 监督 LR
  const order = supervisedRank(history, trainNeg, cand);
  res.lr = metrics(truthIds, order.map((i) => cand[i].aweme_id));

  // 2. TF-IDF 质心（无参数基线，训练只用 history）
  const index = buildIndex([...history, ...cand]);
  const profile = profileOf(index, history.map((h) => h.aweme_id));
  const histIds = new Set(history.map((h) => h.aweme_id));
  const ranked = recommend(index, profile, Math.max(...KS), histIds);
  res.centroid = metrics(truthIds, ranked.map((r) => r.item.aweme_id));

  return res;
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => {
  const m = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
};

// 模式 A：见过（训练=评估，全部批次一起）—— 复现之前的乐观口径
// 模式 B：没见过（按 batch 留一，评估批不参与训练）
const accA = { lr: { r20: [], r50: [], n20: [] }, centroid: { r20: [], r50: [], n20: [] } };
const accB = { lr: { r20: [], r50: [], n20: [] }, centroid: { r20: [], r50: [], n20: [] } };

for (const seed of SEEDS) {
  const { history, truth } = splitPositives(positives, { holdout: HOLDOUT, split: 'random', seed });

  // A：全量负例训练（评估池固定）
  const a = runVariant(history, truth, negHard);
  for (const k of ['lr', 'centroid']) {
    accA[k].r20.push(a[k]['R@20']);
    accA[k].r50.push(a[k]['R@50']);
    accA[k].n20.push(a[k]['N@20']);
  }

  // B：留一个 batch 不参与训练（评估池仍然固定为全部难负例）
  for (const held of batches) {
    const trainNeg = negHard.filter((n) => n.batch !== held);
    if (trainNeg.length < 20) continue;
    const b = runVariant(history, truth, trainNeg);
    for (const k of ['lr', 'centroid']) {
      accB[k].r20.push(b[k]['R@20']);
      accB[k].r50.push(b[k]['R@50']);
      accB[k].n20.push(b[k]['N@20']);
    }
  }
}

const fmt = (a) => `R@20=${mean(a.r20).toFixed(3)}±${sd(a.r20).toFixed(3)}  R@50=${mean(a.r50).toFixed(3)}±${sd(a.r50).toFixed(3)}  N@20=${mean(a.n20).toFixed(3)}`;

console.log('=== 模式 A：训练负例 = 评估负例（见过的口径，之前的做法）===');
console.log(`  LR char ngram  ${fmt(accA.lr)}`);
console.log(`  TF-IDF 质心    ${fmt(accA.centroid)}`);
console.log('');
console.log('=== 模式 B：按 batch 留出（没见过的口径，真实泛化）===');
console.log(`  LR char ngram  ${fmt(accB.lr)}`);
console.log(`  TF-IDF 质心    ${fmt(accB.centroid)}`);

const dropLr = mean(accA.lr.r20) - mean(accB.lr.r20);
const dropCe = mean(accA.centroid.r20) - mean(accB.centroid.r20);
console.log('');
console.log(`泛化落差 R@20：LR ${dropLr.toFixed(3)}，质心 ${dropCe.toFixed(3)}`);
console.log(`模式 B 下 LR vs 质心：R@20 ${mean(accB.lr.r20).toFixed(3)} vs ${mean(accB.centroid.r20).toFixed(3)}`);
