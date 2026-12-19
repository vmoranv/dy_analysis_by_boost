// 对照 JS 手写的监督实现 vs sklearn，确认两者结论一致（不是实现差异导致的假象）。
//
// 结论：JS 版难负例 R@20=0.713 与 sklearn 0.720 一致。
//
// 前置数据: data/<sec_uid>.json + data/negatives-<sec_uid>.json（旧版无分批负例）
// 用法: node src/compare-supervised.mjs
// 性质: 实验脚本，不是日常流程；当前负例池已换成 negatives-batched，此脚本按原样跑会报缺文件。
//       exp/models4.py 是对应的 sklearn 版本（含三池对照）。
import { supervisedRank } from './supervised.mjs';
import { config, dataDir } from './config.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pos = JSON.parse(readFileSync(join(dataDir, `${config.secUid}.json`), 'utf8')).items;
const negEasy = JSON.parse(readFileSync(join(dataDir, `negatives-${config.secUid}.json`), 'utf8')).items;
const disc = JSON.parse(readFileSync(join(dataDir, `discover-${config.secUid}.json`), 'utf8')).items;
const posTags = new Set(pos.flatMap((p) => p.tags));
const negHard = disc.filter((d) => d.tags.some((t) => posTags.has(t)));

const KS = [10, 20, 50];
const HOLDOUT = 20;
const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

function lcg(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function splitRandom(items, holdout, seed) {
  const idx = items.map((_, i) => i);
  const rnd = lcg(seed);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  return { history: idx.slice(holdout).map((i) => items[i]), truth: idx.slice(0, holdout).map((i) => items[i]) };
}

function metrics(truthIds, rankedIds) {
  const out = {};
  for (const k of KS) {
    const top = rankedIds.slice(0, k);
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

function report(name, negatives) {
  const acc = Object.fromEntries(KS.map((k) => [`R@${k}`, []]));
  for (const seed of SEEDS) {
    const { history, truth } = splitRandom(pos, HOLDOUT, seed);
    const candidates = [...truth, ...negatives];
    const order = supervisedRank(history, negatives, candidates);
    const m = metrics(new Set(truth.map((t) => t.aweme_id)), order.map((i) => candidates[i].aweme_id));
    for (const k of KS) acc[`R@${k}`].push(m[`R@${k}`]);
  }
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const sd = (a) => {
    const m = mean(a);
    return Math.sqrt(mean(a.map((x) => (x - m) ** 2)));
  };
  console.log(`${name.padEnd(28)} ${KS.map((k) => `R@${k}=${mean(acc[`R@${k}`]).toFixed(3)}±${sd(acc[`R@${k}`]).toFixed(3)}`).join('  ')}`);
}

console.log('JS 监督实现（char 2-4gram TF-IDF + LR），20 seed random 切分\n');
report(`易负例（无关主题 ${negEasy.length}）`, negEasy);
report(`难负例（discover 共享tag ${negHard.length}）`, negHard);
report(`难负例（discover 全 ${disc.length}）`, disc);
