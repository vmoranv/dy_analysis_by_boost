// 按兴趣面扩召回：每个面用自己内部的 top tag 搜抖音，而不是全局 top tag。
//
// 为什么比全局 top tag 好：全局 top tag 会被高频梗（<tagA>/<tagB>/<tagC>）占满，
// 小众兴趣面（<tagX>、<tagY>）分不到搜索词，召回的候选全集中在主流内容上。
// 按面扩召回能让每个兴趣面都有候选进入池子。
//
// 每条候选都打上 facet 标签，后续可以按面看召回覆盖。
import { searchAll } from './search.mjs';
import { interestFacets } from './persona.mjs';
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
const secUid = rest.filter((a) => !a.startsWith('--'))[0] ?? config.secUid;
const gap = Number(flags.gap ?? 4500);
const perFacet = Number(flags['per-facet'] ?? 4);
const minSize = Number(flags['min-size'] ?? 4);

const posFile = join(dataDir, `${secUid}.json`);
if (!existsSync(posFile)) throw new Error(`先跑 fetch：${posFile} 不存在`);
const positives = JSON.parse(readFileSync(posFile, 'utf8')).items;
const posIds = new Set(positives.map((p) => p.aweme_id));

const facets = interestFacets(positives, { maxFacets: 10, minSize });
if (!facets.length) throw new Error('聚不出兴趣面（样本太散），退回全局 top tag：用 src/negatives-batched.mjs');

const seen = new Set(posIds);
const items = [];
const plan = [];

for (const f of facets) {
  // 面内 tag：按面内出现次数排，剔除只出现 1 次的（搜出来大概率无关）
  const terms = f.topTags.filter((t) => t.count >= 2).slice(0, perFacet).map((t) => t.tag);
  if (!terms.length) {
    console.log(`  [${f.name}] 面内没有出现 ≥2 次的 tag，跳过`);
    continue;
  }
  plan.push({ facet: f.name, size: f.size, terms });
}

console.log(`兴趣面 ${facets.length} 个，搜索计划:`);
for (const p of plan) console.log(`  [${p.facet}] ${p.size} 条 → 搜 ${p.terms.join(' / ')}`);
console.log('');

for (const p of plan) {
  for (const term of p.terms) {
    let got = [];
    try {
      got = await searchAll(term, config.cookie, { pages: 1 });
    } catch (e) {
      console.log(`  [${p.facet}] 搜「${term}」失败：${e.message}`);
    }
    const fresh = got.filter((g) => !seen.has(g.aweme_id));
    fresh.forEach((g) => seen.add(g.aweme_id));
    items.push(...fresh.map((g) => ({ ...g, facet: p.facet, query: term })));
    console.log(`  [${p.facet}] 搜「${term}」→ ${got.length} 条，新增 ${fresh.length}${got.length === 0 ? '（疑似限流）' : ''}`);
    await new Promise((r) => setTimeout(r, gap));
  }
}

if (!items.length) throw new Error('一条候选都没抓到，检查 cookie 是否失效');

// 每个面的召回覆盖
const byFacet = {};
for (const it of items) byFacet[it.facet] = (byFacet[it.facet] ?? 0) + 1;

mkdirSync(dataDir, { recursive: true });
const out = join(dataDir, `facet-recall-${secUid}.json`);
writeFileSync(
  out,
  JSON.stringify(
    {
      sec_uid: secUid,
      fetched_at: new Date().toISOString(),
      note: 'items[].facet 是该候选来自哪个兴趣面；items[].query 是搜索词',
      plan,
      coverage: byFacet,
      items,
    },
    null,
    2,
  ),
);

console.log(`\n候选池 ${items.length} 条 → ${out}`);
console.log(`各面召回覆盖: ${Object.entries(byFacet).map(([k, v]) => `${k}:${v}`).join('  ')}`);

// 对比：全局 top tag 会搜什么
const index = buildIndex(positives);
const globalTags = topTags(profileOf(index), perFacet * 2).map((t) => t.tag);
const facetTerms = new Set(plan.flatMap((p) => p.terms));
const onlyFacet = [...facetTerms].filter((t) => !globalTags.includes(t));
console.log(`\n对比全局 top${perFacet * 2} tag: ${globalTags.join(' / ')}`);
console.log(`按面扩召回独有（全局会漏掉）: ${onlyFacet.join(' / ') || '无'}`);
