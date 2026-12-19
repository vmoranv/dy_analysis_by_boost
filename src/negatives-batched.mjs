// 抓「同域难负例」：用画像 tag 搜抖音，结果按搜索词分批。
//
// 为什么必须分批（这是之前所有评估口径的缺陷）：
//   负例全部来自「用画像 tag 搜抖音」，它们共享大量引流话术
//   （"感谢抖音" "原来…才是抖音…" "为什么…"）。分类器学到的是「有没有这些句式」，
//   而不是「内容合不合口味」。同一批负例既训练又评估时，指标严重虚高：
//     char ngram + LR   R@20: 训练负例=评估负例 0.810 → 换一批 0.280
//     SupCon 微调       R@20: 训练负例=评估负例 0.750 → 换一批 0.100
//   所以评估必须留出「没见过的批次」，否则测的是记忆能力不是推荐能力。
//
// 用法:
//   node src/negatives.mjs [sec_uid] [--tags=14] [--gap=4500]
//   node src/negatives.mjs [sec_uid] --from-tags=<tagA>,<tagB>,<tagC>   指定搜索词
import { searchAll } from './search.mjs';
import { buildIndex, profileOf, topTags } from './engine.mjs';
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
const args = rest.filter((a) => !a.startsWith('--'));
const secUid = args[0] ?? config.secUid;
const gap = Number(flags.gap ?? 4500);

const posFile = join(dataDir, `${secUid}.json`);
if (!existsSync(posFile)) throw new Error(`先跑 fetch：${posFile} 不存在`);
const positives = JSON.parse(readFileSync(posFile, 'utf8')).items;
const posIds = new Set(positives.map((p) => p.aweme_id));
const posTags = new Set(positives.flatMap((p) => p.tags));

let topics;
if (flags['from-tags']) {
  topics = String(flags['from-tags']).split(',').map((s) => s.trim()).filter(Boolean);
} else {
  const index = buildIndex(positives);
  topics = topTags(profileOf(index), Number(flags.tags ?? 14)).map((t) => t.tag);
}

// 每个搜索词一批。同一批内的视频共享该词的搜索结果分布（引流话术），
// 所以「按批留出」才是真的「没见过」。
const seen = new Set(posIds);
const batches = [];
for (const topic of topics) {
  let got = [];
  try {
    got = await searchAll(topic, config.cookie, { pages: 1 });
  } catch (e) {
    console.log(`  搜「${topic}」失败：${e.message}`);
  }
  const fresh = got.filter((g) => !seen.has(g.aweme_id));
  fresh.forEach((g) => seen.add(g.aweme_id));
  const hard = fresh.filter((g) => g.tags.some((t) => posTags.has(t)));
  if (fresh.length) {
    batches.push({ topic, items: fresh, hardCount: hard.length });
    console.log(`  搜「${topic}」→ ${got.length} 条，新增 ${fresh.length}（其中与正例共享 tag ${hard.length}）`);
  } else {
    console.log(`  搜「${topic}」→ ${got.length} 条，新增 0${got.length === 0 ? '（疑似限流）' : ''}`);
  }
  await new Promise((r) => setTimeout(r, gap));
}

if (!batches.length) throw new Error('一个批次都没抓到，检查 cookie 是否失效');

mkdirSync(dataDir, { recursive: true });
const out = join(dataDir, `negatives-batched-${secUid}.json`);
const items = batches.flatMap((b) => b.items.map((it) => ({ ...it, batch: b.topic })));
writeFileSync(
  out,
  JSON.stringify(
    {
      sec_uid: secUid,
      fetched_at: new Date().toISOString(),
      note: 'items[].batch 是搜索词；评估必须按 batch 留出，同批既训练又评估会虚高',
      batches: batches.map((b) => ({ topic: b.topic, size: b.items.length, hard: b.hardCount })),
      items,
    },
    null,
    2,
  ),
);
console.log(`\n${batches.length} 个批次 / 共 ${items.length} 条 → ${out}`);
console.log(`批次大小: ${batches.map((b) => `${b.topic}:${b.items.length}`).join(' ')}`);
const hardTotal = batches.reduce((a, b) => a + b.hardCount, 0);
console.log(`与正例共享 tag 的: ${hardTotal}/${items.length}`);
