// 对比单画像质心 vs 多兴趣簇画像（贪心/kmeans），多 seed 取平均。
//
// 结论：多画像无效——kmeans 在这 114 条上只能聚出 1 个簇（93/94 同簇），
// 因为该用户推荐 tab 本身就是单一同质簇。top20 与单质心 100% 重叠。
// 详见 docs/research.md §3.1。
//
// 前置数据: data/<sec_uid>.json + data/negatives-<sec_uid>.json（旧版无分批负例）
// 用法: node src/compare-modes.mjs --seeds=20
// 性质: 实验脚本，不是日常流程；当前负例池已换成 negatives-batched，此脚本按原样跑会报缺文件。
import { evaluate } from './evaluate.mjs';
import { config, dataDir } from './config.mjs';
import { readFileSync } from 'node:fs';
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
const negatives = JSON.parse(readFileSync(join(dataDir, `negatives-${secUid}.json`), 'utf8')).items;
const positives = JSON.parse(readFileSync(join(dataDir, `${secUid}.json`), 'utf8')).items;

const ks = [10, 20, 50];
const seeds = Array.from({ length: Number(flags.seeds ?? 20) }, (_, i) => i + 1);
const holdout = Number(flags.holdout ?? 20);

const variants = [
  { label: 'single 质心', opts: { mode: 'single' } },
  { label: 'greedy k=4 max', opts: { mode: 'multi', clusters: 4, agg: 'max' } },
  { label: 'kmeans k=3 max', opts: { mode: 'kmeans', clusters: 3, agg: 'max' } },
  { label: 'kmeans k=4 max', opts: { mode: 'kmeans', clusters: 4, agg: 'max' } },
  { label: 'kmeans k=6 max', opts: { mode: 'kmeans', clusters: 6, agg: 'max' } },
  { label: 'kmeans k=10 max', opts: { mode: 'kmeans', clusters: 10, agg: 'max' } },
  { label: 'kmeans k=4 sum', opts: { mode: 'kmeans', clusters: 4, agg: 'sum' } },
];

console.log(`正例 ${positives.length} / 负例 ${negatives.length} / ${seeds.length} 个 seed / random 切分\n`);
const rows = [];
for (const v of variants) {
  const acc = new Map(ks.map((k) => [k, { r: [], n: [] }]));
  let profiles = 0;
  for (const seed of seeds) {
    const m = evaluate(positives, negatives, { holdout, ks, split: 'random', seed, ...v.opts });
    profiles += m.profileCount;
    for (const k of ks) {
      acc.get(k).r.push(m.metrics[`recall@${k}`]);
      acc.get(k).n.push(m.metrics[`ndcg@${k}`]);
    }
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = (a) => {
    const m = mean(a);
    return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
  };
  const row = { label: v.label, profiles: profiles / seeds.length };
  for (const k of ks) {
    row[`r${k}`] = mean(acc.get(k).r);
    row[`rsd${k}`] = sd(acc.get(k).r);
    row[`n${k}`] = mean(acc.get(k).n);
  }
  rows.push(row);
  console.log(
    `${v.label.padEnd(16)} 簇数 ${row.profiles.toFixed(1)}  ` +
      ks.map((k) => `R@${k}=${row[`r${k}`].toFixed(3)}±${row[`rsd${k}`].toFixed(3)}`).join('  ') +
      `  N@20=${row.n20.toFixed(3)}`,
  );
}

const base = rows[0];
console.log('\n相对单画像质心的提升:');
for (const r of rows.slice(1)) {
  console.log(
    `${r.label.padEnd(16)} ` + ks.map((k) => `R@${k} ${(r[`r${k}`] - base[`r${k}`]).toFixed(3)}`).join('  '),
  );
}
