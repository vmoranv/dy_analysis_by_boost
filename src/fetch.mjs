// 抓取某个用户主页「推荐」tab：GET /aweme/v1/web/familiar/recommend/feed/
// 实测结论：不需要 a_bogus / msToken / verifyFp，但必须带登录 cookie，否则 aweme_list 为空。

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const BASE = 'https://www.douyin.com/aweme/v1/web/familiar/recommend/feed/';

function query(secUid, cursor, count) {
  return new URLSearchParams({
    device_platform: '',
    aid: '6383',
    channel: 'channel_pc_web',
    sec_user_id: secUid,
    max_cursor: String(cursor),
    min_cursor: '0',
    whale_cut_token: '',
    count: String(count),
    from: '1',
    update_version_code: '170400',
    version_code: '170400',
    version_name: '17.4.0',
    pc_client_type: '1',
    pc_libra_divert: 'Windows',
    support_h265: '1',
    support_dash: '1',
    cpu_core_num: '16',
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

export async function fetchPage(secUid, cookie, cursor = 0, count = 18) {
  const res = await fetch(`${BASE}?${query(secUid, cursor, count)}`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      Referer: `https://www.douyin.com/user/${secUid}?from_tab_name=main&showTab=recommend`,
      Cookie: cookie,
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.status_code !== 0) throw new Error(`status_code=${json.status_code}`);
  return json;
}

/** 翻到 has_more=false 或游标不再前进为止；按 aweme_id 去重。 */
export async function fetchAll(secUid, cookie, { delayMs = 1200, maxPages = 50 } = {}) {
  const seen = new Set();
  const items = [];
  const pages = [];
  let cursor = 0;

  for (let i = 0; i < maxPages; i++) {
    const json = await fetchPage(secUid, cookie, cursor);
    const list = json.aweme_list ?? [];
    let added = 0;
    for (const a of list) {
      if (!a?.aweme_id || seen.has(a.aweme_id)) continue;
      seen.add(a.aweme_id);
      items.push(normalize(a));
      added++;
    }
    const next = json.max_cursor;
    pages.push({ page: i, cursor, got: list.length, added, has_more: json.has_more, next });
    if (!json.has_more || list.length === 0 || added === 0 || next === cursor) break;
    cursor = next;
    await sleep(delayMs);
  }

  return { items, pages };
}

/** 只留引擎用得上的字段，原始响应一兆多。 */
export function normalize(a) {
  return {
    aweme_id: a.aweme_id,
    desc: a.desc ?? '',
    tags: (a.text_extra ?? []).map((t) => t.hashtag_name).filter(Boolean),
    author: a.author?.nickname ?? '',
    author_sec_uid: a.author?.sec_uid ?? '',
    duration: a.video?.duration ?? 0,
    create_time: a.create_time ?? 0,
    digg_count: a.statistics?.digg_count ?? 0,
    play_count: a.statistics?.play_count ?? 0,
  };
}

