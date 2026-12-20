import { buildIndex, profileOf, recommend, search, topTags } from './engine.mjs';
import { splitPositives } from './evaluate.mjs';
import { fetchAll } from './fetch.mjs';
import { fetchAllPosts } from './posts-http.mjs';
import { searchAll } from './search.mjs';
import { supervisedRank, splitNegativesByBatch } from './supervised.mjs';
import { buildPersona, renderPersona } from './persona.mjs';
import { config, dataDir } from './config.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const [cmd, ...rest] = process.argv.slice(2);
const flags = Object.fromEntries(
  rest
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const [k, v] = a.slice(2).split('=');
      return [k, v ?? true];
    }),
);
const args = rest.filter((a) => !a.startsWith('--'));

/** --max-pages 默认 500，硬上限 1000，防止传超大值导致无限翻页 */
function maxPagesOf(flags) {
  const n = Number(flags['max-pages'] ?? 500);
  if (!Number.isFinite(n)) return 500;
  return Math.min(1000, Math.max(1, Math.floor(n)));
}

const secUidOf = () => args[0] ?? config.secUid;

function loadItems(secUid) {
  const f = join(dataDir, `${secUid}.json`);
  if (!existsSync(f)) throw new Error(`先跑 fetch：${f} 不存在`);
  return JSON.parse(readFileSync(f, 'utf8')).items;
}

function save(name, payload) {
  mkdirSync(dataDir, { recursive: true });
  const out = join(dataDir, name);
  writeFileSync(out, JSON.stringify(payload, null, 2));
  return out;
}

function show(hits) {
  for (const h of hits) {
    console.log(`${h.score.toFixed(4)}  ${h.item.aweme_id}  [${h.item.tags.slice(0, 5).join(',')}]  ${h.item.desc.slice(0, 40)}`);
  }
}

if (cmd === 'fetch') {
  const secUid = secUidOf();
  const report = (label, items, pages, source) => {
    const out = save(`${secUid}.json`, {
      sec_uid: secUid,
      fetched_at: new Date().toISOString(),
      source,
      pages,
      items,
    });
    console.log(`${label} 抓到 ${items.length} 条，${pages.length} 页 → ${out}`);
    for (const p of pages) {
      console.log(`  page ${p.page} cursor=${p.cursor} got=${p.got} new=${p.added} has_more=${p.has_more}`);
    }
  };

  const postOpts = { delayMs: config.delayMs, maxPages: maxPagesOf(flags) };

  // 先试推荐 tab。只有主页没作品的用户抖音才填推荐流，所以大多数用户这里是空的。
  const rec = await fetchAll(secUid, config.cookie, { delayMs: config.delayMs });
  if (rec.items.length) {
    report('推荐 tab', rec.items, rec.pages, 'recommend');
  } else {
    console.log('推荐 tab 无内容（该用户主页有作品，抖音不填推荐流）→ 改抓作品');
    const posts = await fetchAllPosts(secUid, config.cookie, postOpts);
    if (!posts.items.length) {
      console.log('作品列表也是空的：该用户可能设为私密/无作品，或 cookie 已失效（先跑 check-cookie）');
      process.exit(2);
    }
    report('作品列表', posts.items, posts.pages, 'posts');
  }
} else if (cmd === 'posts') {
  // 强制走作品路径（跳过推荐 tab 试探）
  const secUid = secUidOf();
  const { items, pages } = await fetchAllPosts(secUid, config.cookie, {
    delayMs: config.delayMs,
    maxPages: maxPagesOf(flags),
  });
  const out = save(`${secUid}.json`, {
    sec_uid: secUid,
    fetched_at: new Date().toISOString(),
    source: 'posts',
    pages,
    items,
  });
  console.log(`作品列表抓到 ${items.length} 条，${pages.length} 页 → ${out}`);
  for (const p of pages) {
    console.log(`  page ${p.page} cursor=${p.cursor} got=${p.got} new=${p.added} has_more=${p.has_more}`);
  }
} else if (cmd === 'profile') {
  const index = buildIndex(loadItems(secUidOf()));
  const profile = profileOf(index);
  console.log(`样本 ${index.n} 条，画像 top tags:`);
  for (const t of topTags(profile, Number(flags.n ?? 30))) console.log(`  ${t.weight.toFixed(4)}  ${t.tag}`);
} else if (cmd === 'persona') {
  // 可读画像：核心 tag + 兴趣面 + 消费形态 + 作者集中度。
  // 刻意不用 char ngram 特征——实测 topFeatures 出来的全是「为什么我和女」这类
  // 句子片段，人读不了。画像走 tag 层统计量。
  const secUid = secUidOf();
  const items = loadItems(secUid);
  const p = buildPersona(items, { topN: Number(flags.n ?? 25) });
  console.log(renderPersona(p));
  if (flags.json) {
    const { profile: _p, index: _i, ...rest } = p;
    const out = save(`persona-${secUid}.json`, { sec_uid: secUid, built_at: new Date().toISOString(), ...rest });
    console.log(`\n→ ${out}`);
  }
} else if (cmd === 'search') {
  const [secUid, query] = args;
  const index = buildIndex(loadItems(secUid ?? config.secUid));
  const hits = search(index, query, Number(flags.k ?? 10));
  if (!hits.length) console.log('无命中（查询里的词库里都没有）');
  show(hits);
} else if (cmd === 'recommend') {
  const items = loadItems(secUidOf());
  const index = buildIndex(items);
  const profile = profileOf(index);
  const hits = recommend(index, profile, Number(flags.k ?? 10), new Set(items.map((i) => i.aweme_id)));
  console.log(`画像 top: ${topTags(profile, 8).map((t) => t.tag).join(' / ')}`);
  console.log('基于画像在库内检索（已排除全部已知视频）:');
  show(hits);
} else if (cmd === 'discover') {
  // 用画像 tag 去抖音搜，把候选拉回本地库，再用本地引擎排序。
  // 搜索接口无签名时只有第一页（offset>0 返回空），所以候选池靠多 tag 累积。
  // 连续搜太快会被限流成空结果，所以每个 tag 之间要留足间隔。
  const secUid = secUidOf();
  const items = loadItems(secUid);
  const index = buildIndex(items);
  const profile = profileOf(index);
  const tags = topTags(profile, Number(flags.tags ?? 5)).map((t) => t.tag);
  const seen = new Set(items.map((i) => i.aweme_id));
  const pool = [];
  const gap = Number(flags.gap ?? 3000);
  for (const tag of tags) {
    let got = [];
    try {
      got = await searchAll(tag, config.cookie, { pages: 1 });
    } catch (e) {
      console.log(`  搜「${tag}」失败：${e.message}`);
    }
    const fresh = got.filter((g) => !seen.has(g.aweme_id));
    fresh.forEach((g) => seen.add(g.aweme_id));
    pool.push(...fresh);
    console.log(`  搜「${tag}」→ ${got.length} 条，新增 ${fresh.length}${got.length === 0 ? '（疑似限流）' : ''}`);
    await new Promise((r) => setTimeout(r, gap));
  }
  const out = save(`discover-${secUid}.json`, { sec_uid: secUid, tags, fetched_at: new Date().toISOString(), items: pool });
  console.log(`候选池 ${pool.length} 条 → ${out}`);
  if (!pool.length) console.log('候选池为空，无法排序');
  else if (flags.rank === 'supervised') {
    // 监督排序：历史=正类、负例=负类，候选单独打分。
    //
    // 生产口径必须按批留出训练：负例共享引流话术（"感谢抖音" "原来…才是抖音…"），
    // 全量训练时分类器学到的是句式指纹而非内容偏好（topFeatures 实证权重最大的是
    // "ar" "都没" " 为什么"）。见 docs/research.md §5.9。
    const negFile = join(dataDir, `negatives-batched-${secUid}.json`);
    if (!existsSync(negFile)) {
      console.log(`缺少分批负例 ${negFile}`);
      console.log('先跑: node src/negatives-batched.mjs  （按搜索词分批，才能留出自检集）');
      process.exit(1);
    }
    const negAll = JSON.parse(readFileSync(negFile, 'utf8')).items;
    const posTags = new Set(items.flatMap((i) => i.tags));
    const negHard = negAll.filter((n) => n.tags.some((t) => posTags.has(t)));

    // 自检必须多轮轮转：方差分解（src/diag-variance.mjs）显示 67% 的方差来自
    // 「留出哪一批」而非 seed——承载正类核心信号的批次（某高频 tag 在正例出现 34 次）
    // 一旦被留出，R@20 就掉到 0.390。单次留出的自检数字不可信（实测能低到 0.250）。
    //
    // 口径必须与 src/eval-generalize.mjs 一致，否则数字不可比：
    //   - 切分用 random（time 切分有偏：推荐 tab 末尾是长尾杂项，见 §5.6）
    //   - 候选池固定为全部难负例，只让训练集排除留出批
    //     （池子变小会让任务变简单，实测能虚高到 0.381）
    //   - holdoutRatio 默认 1/batch 数 ≈ 留 1 批，跟 eval-generalize 的模式 B 同口径
    const nBatches = new Set(negHard.map((n) => n.batch)).size;
    const holdoutRatio = Number(flags.holdout ?? 1 / Math.max(2, nBatches));
    const rounds = Number(flags.rounds ?? 12);

    const selfChecks = [];
    const { history: h0, truth: t0 } = splitPositives(items, { holdout: 20, split: 'random', seed: 1 });
    const evalPool = [...t0, ...negHard];
    const t0Ids = new Set(t0.map((t) => t.aweme_id));
    for (let r = 1; r <= rounds; r++) {
      const { train, held } = splitNegativesByBatch(negHard, { holdoutRatio, seed: r });
      if (!held.length) continue;
      const order = supervisedRank(h0, train, evalPool);
      const hit = order
        .slice(0, 20)
        .map((i) => evalPool[i].aweme_id)
        .filter((id) => t0Ids.has(id)).length;
      selfChecks.push(hit / t0.length);
    }
    const mean = selfChecks.reduce((a, b) => a + b, 0) / Math.max(1, selfChecks.length);
    const sd = Math.sqrt(selfChecks.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, selfChecks.length));

    const { train } = splitNegativesByBatch(negHard, { holdoutRatio, seed: Number(flags.seed ?? 1) });
    const order = supervisedRank(items, train, pool);

    console.log(`训练负例 ${train.length} 条（难负例共 ${negHard.length}，${nBatches} 批，留出 1 批）`);
    console.log(
      `自检 R@20 = ${mean.toFixed(3)}±${sd.toFixed(3)}（${selfChecks.length} 轮按批留出；单轮 ${Math.min(...selfChecks).toFixed(3)}–${Math.max(...selfChecks).toFixed(3)}）`,
    );
    console.log('  这是面对新候选的真实期望。全量训练口径会虚高到 0.670——那是「记住负例」不是推荐能力。');
    console.log(`  方差 67% 来自「留出哪一批」（src/diag-variance.mjs），单轮数字不可信，必须看均值±sd。`);
    console.log('');
    console.log('监督排序（历史=正类，留出后的训练负例=负类）:');
    order.slice(0, Number(flags.k ?? 10)).forEach((i, n) => {
      const it = pool[i];
      console.log(`${String(n + 1).padStart(2)}. ${it.aweme_id}  [${it.tags.slice(0, 5).join(',')}]  ${it.desc.slice(0, 40)}`);
    });
  } else {
    const poolIndex = buildIndex(pool);
    console.log('按画像相似度排序:');
    show(recommend(poolIndex, profile, Number(flags.k ?? 10)));
  }
} else {
  console.log(`用法:
  node src/cli.mjs fetch [sec_uid] [--max-pages=500]  先试推荐 tab，空则抓作品（sec_uid 缺省读 DY_SEC_UID）
  node src/cli.mjs posts [sec_uid] [--max-pages=500]  强制抓作品列表（全量翻页）
  node src/cli.mjs persona [sec_uid] [--json]     可读用户画像（核心tag/兴趣面/消费形态/作者集中度）
  node src/cli.mjs profile [sec_uid] [--n=30]     输出画像 tag 权重（机器可读）
  node src/cli.mjs search [sec_uid] "<查询>" [--k=10]
  node src/cli.mjs recommend [sec_uid] [--k=10]
  node src/cli.mjs discover [sec_uid] [--tags=5] [--k=10] [--rank=supervised]
                                                 用画像 tag 搜抖音，拉候选池回本地排序
                                                 --rank=supervised 用监督模型（难负例下更强）

密钥只从 .env 读，见 .env.example`);
}
