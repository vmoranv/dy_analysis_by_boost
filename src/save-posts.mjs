// 从 stdin 读取 page_evaluate 结果（支持 base64 包装，规避 PowerShell 管道中文乱码）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from './config.mjs';

const [secUid, inputFile] = process.argv.slice(2);
if (!secUid) {
  console.error('用法: node src/save-posts.mjs <sec_uid> [json文件]');
  process.exit(1);
}
let raw = (inputFile ? readFileSync(inputFile, 'utf8') : readFileSync(0, 'utf8')).trim();

// page_evaluate 若返回 {result: "<base64>"} 则先解码
try {
  const outer = JSON.parse(raw);
  if (outer?.result && typeof outer.result === 'string') {
    raw = outer.result;
  }
} catch {}
if (/^[A-Za-z0-9+/=]+$/.test(raw) && raw.length % 4 === 0) {
  try { raw = Buffer.from(raw, 'base64').toString('utf8'); } catch {}
}

const parsed = JSON.parse(raw);
const items = Array.isArray(parsed) ? parsed : parsed.items;
if (!Array.isArray(items) || !items.length) {
  console.error('没有作品数据');
  process.exit(1);
}

const cnt = new Map();
for (const it of items) for (const t of it.tags ?? []) cnt.set(t, (cnt.get(t) ?? 0) + 1);
const threshold = Math.max(3, Math.ceil(items.length * 0.1));
const authorTags = new Set([...cnt].filter(([, c]) => c >= threshold).map(([t]) => t));
const own = items.filter((it) => (it.tags ?? []).some((t) => authorTags.has(t)));
if (!own.length) {
  console.error(`过滤后为空（作者标记 tag: ${[...authorTags].join(', ') || '无'}）`);
  process.exit(1);
}

const normalized = own.map((it) => ({
  aweme_id: it.aweme_id,
  desc: it.desc ?? '',
  tags: it.tags ?? [],
  author: it.author ?? '',
  author_sec_uid: secUid,
  duration: it.duration ?? 0,
  create_time: it.create_time ?? 0,
  digg_count: it.digg_count ?? 0,
  play_count: it.play_count ?? 0,
  source: 'posts',
}));

mkdirSync(dataDir, { recursive: true });
const out = join(dataDir, `${secUid}.json`);
writeFileSync(out, JSON.stringify({ sec_uid: secUid, fetched_at: new Date().toISOString(), source: 'posts', pages: [], items: normalized }, null, 2));
console.log(`写入 ${normalized.length}/${items.length} 条 → ${out}`);
console.log(`作者标记 tag (≥${threshold}次): ${[...authorTags].slice(0, 12).join(', ')}`);
