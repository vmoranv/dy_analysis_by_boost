// 从 KuaiRec 构造负例池：抖音抓下来的视频是正例，KuaiRec 里该用户没看过的视频当负例。
//
// 为什么需要外部负例：只在自己池内排序测的是「同质性/去重能力」，不是推荐质量。
// 论文依据见 docs/research.md：Krichene & Rendle 2020 证明采样指标与全库排序不一致，
// 候选池只有千级时全库排序成本可忽略，所以不做 1正+99负 的采样。
//
// 数据来源：Zenodo 10.5281/zenodo.18164998，CC BY-SA 4.0（署名 + 相同方式共享）。
// 注意 KuaiRec 是快手数据不是抖音，但中文内容 tag 的分布足够当「确知不喜欢」的对照。

import { readFileSync, existsSync } from 'node:fs';

function parseCsvLine(l) {
  const o = [];
  let c = '';
  let q = false;
  for (const ch of l) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { o.push(c); c = ''; }
    else c += ch;
  }
  o.push(c);
  return o;
}

/** kuairec_caption_category.csv → Map<video_id, {desc, tags, category}> */
export function loadKuaiRecItems(path) {
  if (!existsSync(path)) throw new Error(`找不到 KuaiRec caption 文件：${path}`);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  const hdr = parseCsvLine(lines[0]);
  const iId = hdr.indexOf('video_id');
  const iCap = hdr.indexOf('caption');
  const iTopic = hdr.indexOf('topic_tag');
  const iCat = hdr.indexOf('first_level_category_name');
  if (iId < 0 || iCap < 0 || iTopic < 0) throw new Error('caption 文件列名对不上');

  const map = new Map();
  for (let i = 1; i < lines.length; i++) {
    const f = parseCsvLine(lines[i]);
    const id = f[iId];
    if (!id) continue;
    const raw = (f[iTopic] || '').trim();
    // topic_tag 形如 "[a,b,c]"
    const tags = raw
      .replace(/^\[|\]$/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    map.set(String(id), {
      aweme_id: `kr_${id}`,
      desc: f[iCap] ?? '',
      tags,
      category: iCat >= 0 ? f[iCat] : '',
    });
  }
  return map;
}

/**
 * 读 KuaiRec small_matrix.csv（1411 用户 × 3327 视频，密度 99.6%）。
 * 返回 Map<user_id, Map<video_id, watch_ratio>>。
 */
export function loadMatrix(path) {
  if (!existsSync(path)) throw new Error(`找不到 KuaiRec 矩阵文件：${path}`);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean);
  const hdr = parseCsvLine(lines[0]);
  const iUser = hdr.indexOf('user_id');
  const iVideo = hdr.indexOf('video_id');
  const iRatio = hdr.indexOf('watch_ratio');
  if (iUser < 0 || iVideo < 0) throw new Error(`矩阵文件列名对不上：${hdr.join(',')}`);

  const users = new Map();
  for (let i = 1; i < lines.length; i++) {
    const f = parseCsvLine(lines[i]);
    const u = String(f[iUser]);
    const v = String(f[iVideo]);
    const r = Number(f[iRatio] ?? 0);
    if (!users.has(u)) users.set(u, new Map());
    users.get(u).set(v, r);
  }
  return users;
}

/**
 * 取某个 KuaiRec 用户「不喜欢」的带 tag 视频当负例。
 *
 * 判据用 watch_ratio 低于 threshold，而不是「矩阵里没有」。
 * small_matrix 密度 99.6%，几乎每个视频每个用户都有观测，「矩阵外」对所有用户
 * 是同一批视频，测不出任何用户差异（实测踩过：5 个用户的负例池完全相同）。
 */
export function negativesFor(userId, matrix, items, { limit = 500, threshold = 0.5 } = {}) {
  const watched = matrix.get(String(userId));
  if (!watched) throw new Error(`KuaiRec 里没有用户 ${userId}`);
  const scored = [];
  for (const [vid, r] of watched) {
    if (r >= threshold) continue; // 看得多的不算负例
    const item = items.get(vid);
    if (!item?.tags.length) continue; // 没 tag 的对 tag 引擎没意义
    scored.push({ r, item });
  }
  scored.sort((a, b) => a.r - b.r); // 看得最少的优先
  return scored.slice(0, limit).map((s) => s.item);
}

/** 该用户真正喜欢的视频（用来验证负例方向没搞反） */
export function positivesFor(userId, matrix, items, { limit = 50, minRatio = 1 } = {}) {
  const watched = matrix.get(String(userId));
  if (!watched) throw new Error(`KuaiRec 里没有用户 ${userId}`);
  const scored = [];
  for (const [vid, r] of watched) {
    if (r < minRatio) continue;
    const item = items.get(vid);
    if (item?.tags.length) scored.push({ r, item });
  }
  scored.sort((a, b) => b.r - a.r);
  return scored.slice(0, limit).map((s) => s.item);
}
