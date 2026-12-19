// 按关键词搜视频：GET /aweme/v1/web/search/item/
// 实测：结果在 data[].aweme_info（不是 aweme_list）；不带 a_bogus 也能拿到 20 条；
// 但必须带 cookie —— 不带直接 status_code=2483。
import { normalize } from './fetch.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const BASE = 'https://www.douyin.com/aweme/v1/web/search/item/';

function query(keyword, offset, count) {
  return new URLSearchParams({
    device_platform: 'webapp',
    aid: '6383',
    channel: 'channel_pc_web',
    search_channel: 'aweme_video_web',
    enable_history: '1',
    keyword,
    search_source: 'normal_search',
    query_correct_type: '1',
    is_filter_search: '0',
    from_group_id: '',
    disable_rs: '0',
    offset: String(offset),
    count: String(count),
    need_filter_settings: '1',
    list_type: 'single',
    update_version_code: '170400',
    pc_client_type: '1',
    pc_libra_divert: 'Windows',
    support_h265: '1',
    support_dash: '1',
    cpu_core_num: '16',
    version_code: '170400',
    version_name: '17.4.0',
    cookie_enabled: 'true',
    screen_width: '1707',
    screen_height: '1067',
    browser_language: 'zh-CN',
    browser_platform: 'Win32',
    browser_name: 'Chrome',
    browser_version: '159.0.0.0',
    browser_online: 'true',
    engine_name: 'Blink',
    engine_version: '159.0.0.0',
    os_name: 'Windows',
    os_version: '10',
    device_memory: '16',
    platform: 'PC',
    downlink: '10',
    effective_type: '4g',
    round_trip_time: '150',
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function searchPage(keyword, cookie, offset = 0, count = 20) {
  const res = await fetch(`${BASE}?${query(keyword, offset, count)}`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      Referer: `https://www.douyin.com/search/${encodeURIComponent(keyword)}?type=video`,
      Cookie: cookie,
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  // 2483 = 未登录；0 但列表空 = 关键词无结果
  if (json.status_code === 2483) throw new Error('cookie 已失效或未登录（status_code=2483），请更新 .env 里的 DY_COOKIE');
  if (json.status_code !== 0) throw new Error(`status_code=${json.status_code}`);
  return json;
}

/** data[].aweme_info 才是视频；data[].type=1 表示视频卡片。 */
export function extract(json) {
  const list = json.data ?? [];
  const out = [];
  for (const row of list) {
    const a = row?.aweme_info;
    if (a?.aweme_id) out.push(normalize(a));
  }
  return out;
}

/**
 * 搜一个关键词。
 * 无签名时只有第一页（offset>0 返回空），所以默认只取 1 页。
 * 空结果既可能是「真没结果」也可能是限流，所以退避重试几次再放弃。
 */
export async function searchAll(keyword, cookie, { pages = 1, count = 20, delayMs = 1200, retries = 3, backoffMs = 8000 } = {}) {
  const seen = new Set();
  const items = [];
  for (let i = 0; i < pages; i++) {
    let got = [];
    for (let attempt = 0; attempt <= retries; attempt++) {
      const json = await searchPage(keyword, cookie, i * count, count);
      got = extract(json);
      if (got.length) break;
      if (attempt < retries) await sleep(backoffMs * (attempt + 1));
    }
    let added = 0;
    for (const it of got) {
      if (seen.has(it.aweme_id)) continue;
      seen.add(it.aweme_id);
      items.push(it);
      added++;
    }
    if (got.length === 0 || added === 0) break;
    if (i < pages - 1) await sleep(delayMs);
  }
  return items;
}
