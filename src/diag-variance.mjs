// 诊断模式 B 的方差来源：是 seed（正例切分）还是 batch（留出哪批）？
//
// 模式 B 的 ±0.121 是把 5 seed × 12 batch = 60 次结果混在一起算的标准差。
// 要判断「波动大」到底来自哪，必须做方差分解：
//   - 固定 seed，看不同 batch 的波动（batch 效应）
//   - 固定 batch，看不同 seed 的波动（seed 效应）
//
// 结论：batch 效应占 67%，seed 占 20%。不是噪声，是结构性的——
// 承载正类核心信号的批次（某高频 tag 在正例出现 34 次）一旦被留出，R@20 掉到 0.390。
// 所以单次留出的自检数字不可信，必须多轮看均值±sd。详见 docs/research.md §5.9。
//
// 前置数据: data/<sec_uid>.json + data/negatives-batched-<sec_uid>.json
// 用法: node src/diag-variance.mjs
// 性质: 诊断脚本，跑一次约 10 分钟，不接进 npm test。
import { splitPositives } from './evaluate.mjs';
import { supervisedRank } from './supervised.mjs';
import { config, dataDir } from './config.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const positives = JSON.parse(readFileSync(join(dataDir, `${config.secUid}.json`), 'utf8')).items;
const negAll = JSON.parse(readFileSync(join(dataDir, `negatives-batched-${config.secUid}.json`), 'utf8')).items;
const posTags = new Set(positives.flatMap((p) => p.tags));
const negHard = negAll.filter((n) => n.tags.some((t) => posTags.has(t)));
const batches = [...new Set(negHard.map((n) => n.batch))].sort();

const KS = [10, 20, 50];
const HOLDOUT = 20;
const SEEDS = [1, 2, 3, 4, 5];

function metrics(truthIds, ranked) {
  let hit = 0;
  const top = ranked.slice(0, 20);
  top.forEach((id, i) => {
    if (truthIds.has(id)) hit++;
  });
  return hit / truthIds.size;
}

function score(seed, held) {
  const { history, truth } = splitPositives(positives, { holdout: HOLDOUT, split: 'random', seed });
  const trainNeg = held === null ? negHard : negHard.filter((n) => n.batch !== held);
  const cand = [...truth, ...negHard]; // 评估池固定
  const order = supervisedRank(history, trainNeg, cand);
  return metrics(new Set(truth.map((t) => t.aweme_id)), order.map((i) => cand[i].aweme_id));
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => {
  const m = mean(a);
  return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
};

// 矩阵：行 seed，列 batch
const grid = SEEDS.map((s) => batches.map((b) => score(s, b)));
const modeA = SEEDS.map((s) => score(s, null));

console.log(`评估池固定 ${negHard.length} 条难负例，${SEEDS.length} seed × ${batches.length} batch\n`);
console.log('=== 按 seed 看（每行内不同 batch 的波动）===');
console.log('seed   模式A    模式B均值±sd    最小    最大');
SEEDS.forEach((s, i) => {
  const row = grid[i];
  console.log(
    `${String(s).padEnd(5)}  ${modeA[i].toFixed(3)}   ${mean(row).toFixed(3)}±${sd(row).toFixed(3)}   ${Math.min(...row).toFixed(3)}   ${Math.max(...row).toFixed(3)}`,
  );
});
const seedSd = sd(SEEDS.map((_, i) => mean(grid[i])));
console.log(`\nseed 效应（各 seed 均值的 sd）: ${seedSd.toFixed(3)}`);

console.log('\n=== 按 batch 看（每列内不同 seed 的波动）===');
console.log('batch          训练负例数  模式B均值±sd    最小    最大');
const batchMeans = [];
batches.forEach((b, j) => {
  const col = grid.map((r) => r[j]);
  batchMeans.push(mean(col));
  const n = negHard.filter((n) => n.batch !== b).length;
  console.log(
    `${b.padEnd(14)} ${String(n).padEnd(10)}  ${mean(col).toFixed(3)}±${sd(col).toFixed(3)}   ${Math.min(...col).toFixed(3)}   ${Math.max(...col).toFixed(3)}`,
  );
});
const batchSd = sd(batchMeans);
console.log(`\nbatch 效应（各 batch 均值的 sd）: ${batchSd.toFixed(3)}`);

console.log('\n=== 方差分解 ===');
const all = grid.flat();
console.log(`总体: 均值 ${mean(all).toFixed(3)}  sd ${sd(all).toFixed(3)}`);
console.log(`  seed 效应  ${seedSd.toFixed(3)}  (${((seedSd ** 2) / (sd(all) ** 2) * 100).toFixed(0)}% 方差)`);
console.log(`  batch 效应 ${batchSd.toFixed(3)}  (${((batchSd ** 2) / (sd(all) ** 2) * 100).toFixed(0)}% 方差)`);
console.log(`模式 A（不按批留出）sd: ${sd(modeA).toFixed(3)}  均值 ${mean(modeA).toFixed(3)}`);
