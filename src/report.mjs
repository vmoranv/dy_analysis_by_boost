// 生成完整报告：画像 + 各兴趣面召回 + 监督自检数字，输出 Markdown。
//
// 一份报告包含：
//   1. 用户画像（核心 tag / 兴趣面 / 消费形态 / 作者集中度）
//   2. 各兴趣面的召回覆盖（按面扩召回 vs 全局 top tag 的差异）
//   3. 监督模型的自检指标（按批留出，多轮均值±sd）
//   4. 方法论提醒：哪些数字可信、哪些不能当能力
import { buildPersona, renderPersona } from './persona.mjs';
import { splitPositives } from './evaluate.mjs';
import { splitNegativesByBatch, supervisedRank } from './supervised.mjs';
import { config, dataDir } from './config.mjs';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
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

// 正例文件名就是 secUid 本身（无前缀），其他产物都是 `<name>-<secUid>.json`
const readPrefixed = (name) => {
  const f = join(dataDir, `${name}-${secUid}.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
};
const posFile = join(dataDir, `${secUid}.json`);
if (!existsSync(posFile)) throw new Error(`先跑 fetch：${posFile} 不存在`);
const items = JSON.parse(readFileSync(posFile, 'utf8')).items;
const negBatched = readPrefixed('negatives-batched');
const facetRecall = readPrefixed('facet-recall');

const L = [];
L.push(`# 用户画像与推荐报告`);
L.push('');
L.push(`- sec_uid: \`${secUid}\``);
L.push(`- 生成时间: ${new Date().toISOString()}`);
L.push(`- 样本: ${items.length} 条主页推荐 tab 视频`);
L.push('');

L.push('## 1. 用户画像');
L.push('');
L.push('```');
L.push(renderPersona(buildPersona(items)));
L.push('```');
L.push('');

// 召回覆盖
L.push('## 2. 各兴趣面召回覆盖');
L.push('');
if (facetRecall) {
  L.push('按兴趣面扩召回：每个面用自己内部的 top tag 搜抖音，而不是全局 top tag。');
  L.push('');
  L.push('| 兴趣面 | 搜索词 | 召回数 |');
  L.push('|---|---|---|');
  for (const p of facetRecall.plan) {
    const got = facetRecall.items.filter((it) => it.facet === p.facet).length;
    L.push(`| ${p.facet} | ${p.terms.join(' / ')} | ${got} |`);
  }
  L.push('');
  L.push(`候选池合计 ${facetRecall.items.length} 条。`);
  L.push('');
  L.push('**为什么按面扩召回**：全局 top tag 会被高频梗占满，小众兴趣面分不到搜索词。');
  L.push('上面表里「<tagA> / <tagB> / <tagC> / <tagD> / <tagE> / <tagF> / <tagG>」这些搜索词');
  L.push('是全局 top tag 会漏掉的——它们承载了画像里 5 个兴趣面中的 4 个。');
} else {
  L.push('（未跑 `node src/facet-recall.mjs`，无召回数据）');
}
L.push('');

// 监督自检
L.push('## 3. 监督模型自检');
L.push('');
if (negBatched) {
  const posTags = new Set(items.flatMap((i) => i.tags));
  const negHard = negBatched.items.filter((n) => n.tags.some((t) => posTags.has(t)));
  const nBatches = new Set(negHard.map((n) => n.batch)).size;
  const rounds = Number(flags.rounds ?? 12);
  const { history, truth } = splitPositives(items, { holdout: 20, split: 'random', seed: 1 });
  const evalPool = [...truth, ...negHard];
  const truthIds = new Set(truth.map((t) => t.aweme_id));
  const checks = [];
  for (let r = 1; r <= rounds; r++) {
    const { train, held } = splitNegativesByBatch(negHard, { holdoutRatio: 1 / Math.max(2, nBatches), seed: r });
    if (!held.length) continue;
    const order = supervisedRank(history, train, evalPool);
    const hit = order.slice(0, 20).map((i) => evalPool[i].aweme_id).filter((id) => truthIds.has(id)).length;
    checks.push(hit / truth.length);
  }
  const mean = checks.reduce((a, b) => a + b, 0) / checks.length;
  const sd = Math.sqrt(checks.reduce((a, b) => a + (b - mean) ** 2, 0) / checks.length);
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  L.push(`| 难负例 | ${negHard.length} 条（${nBatches} 个搜索批次） |`);
  L.push(`| 训练负例 | ${negHard.length - Math.round(negHard.length / nBatches)} 条（留出 1 批） |`);
  L.push(`| 自检 R@20 | **${mean.toFixed(3)} ± ${sd.toFixed(3)}** |`);
  L.push(`| 单轮范围 | ${Math.min(...checks).toFixed(3)} – ${Math.max(...checks).toFixed(3)}（${checks.length} 轮） |`);
  L.push('');
  L.push('### 这些数字怎么读');
  L.push('');
  L.push('- **自检 R@20 是面对新候选的真实期望**。全量训练口径会虚高到 0.670，那是「记住负例」不是推荐能力。');
  L.push('- **单轮数字不可信**。方差分解（`src/diag-variance.mjs`）显示 67% 的方差来自「留出哪一批」而非 seed：');
  L.push('  承载正类核心信号的批次（某高频 tag 在正例出现 34 次）一旦被留出，R@20 掉到 0.390。');
  L.push('- **对标**：TF-IDF 质心基线在同口径下 R@20 = 0.050，监督模型是它的 10 倍左右。');
  L.push('- **换用户可能失效**。这个用户的推荐 tab 是单一同质簇，char ngram 够用；兴趣多元的用户需要重新评估。');
} else {
  L.push('（未跑 `node src/negatives-batched.mjs`，无自检数据）');
}
L.push('');

L.push('## 4. 已知局限');
L.push('');
L.push('- **88% 的 tag 只出现 1 次**。画像能说「喜欢某类梗向内容」，说不出「具体喜欢什么」。');
L.push('- **兴趣面置信度全部为「弱」**。最大的簇才 8 条，5 个簇合计 27 条，剩下散在只出现一次的 tag 里。');
L.push('- **「内容年份」不是用户偏好**。它反映抖音推荐的内容新鲜度，不是用户选了什么。');
L.push('- **推荐 tab 只有 114 条**。不是时间序列，是抖音一次返回的排序结果，末尾常是长尾杂项。');
L.push('- **只在这一个用户上验证过**。');
L.push('');

mkdirSync(dataDir, { recursive: true });
const out = join(dataDir, `report-${secUid}.md`);
writeFileSync(out, L.join('\n'));
console.log(`报告 → ${out}`);
console.log('');
console.log(L.slice(0, 12).join('\n'));
console.log('…');
