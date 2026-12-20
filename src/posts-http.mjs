// 抓用户主页作品列表：GET /aweme/v1/web/aweme/post/
//
// 与推荐 tab / 搜索不同，作品接口**需要签名**（实测 403）：
//   - 缺 uifid        → Blocked by ArgusSecurityPlugin Uifid Not Found
//   - 缺 x-secsdk-web-signature → Blocked by ArgusSecurityPlugin Signature Not Found
// 两者都由 npm `abogus` 生成（MIT，零依赖）：
//   signParams(params, {url, userAgent, uifid}) → 带 a_bogus 的 params
//   signWebUrl(url, {uifid})                   → 追加 uifid + timestamp + x-secsdk-web-signature
//
// 签名绑 URL，所以翻页必须每页重新签名（改 max_cursor 后旧签名失效）。
import { signParams, signWebUrl } from 'abogus';
import { normalize } from './fetch.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const BASE = '/aweme/v1/web/aweme/post/';

function params(secUid, cursor, count) {
  return {
    device_platform: 'webapp',
    aid: '6383',
    channel: 'channel_pc_web',
    sec_user_id: secUid,
    max_cursor: String(cursor),
    count: String(count),
    publish_video_strategy_type: '2',
    from_user_page: '1',
    version_code: '170400',
    version_name: '17.4.0',
    update_version_code: '170400',
    pc_client_type: '1',
    cookie_enabled: 'true',
    browser_language: 'zh-CN',
    browser_platform: 'Win32',
    browser_name: 'Chrome',
    browser_version: '159.0.0.0',
    browser_online: 'true',
    engine_name: 'Blink',
    engine_version: '159.0.0.0',
    os_name: 'Windows',
    os_version: '10',
    platform: 'PC',
    downlink: '10',
    effective_type: '4g',
    round_trip_time: '50',
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** cookie 里必须有 UIFID，签名和 URL 参数都要用 */
export function uifidOf(cookie) {
  const v = (cookie.match(/UIFID=([^;]+)/) ?? [])[1];
  if (!v) throw new Error('cookie 里没有 UIFID，无法给作品接口签名。重新从浏览器复制完整 Cookie');
  return v;
}

export async function fetchPostPage(secUid, cookie, cursor = 0, count = 18) {
  const uifid = uifidOf(cookie);
  const signed = signParams(params(secUid, cursor, count), { url: BASE, userAgent: UA, uifid });
  let url = `${BASE}?${new URLSearchParams(signed.params).toString()}`;
  url = signWebUrl(url, { uifid });

  const res = await fetch(`https://www.douyin.com${url}`, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/json, text/plain, */*',
      Referer: `https://www.douyin.com/user/${secUid}?showTab=post`,
      Cookie: cookie,
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.status_code !== 0) throw new Error(`status_code=${json.status_code}`);
  return json;
}

/** 翻到 has_more=false 或游标不再前进；按 aweme_id 去重 */
export async function fetchAllPosts(secUid, cookie, { delayMs = 1200, maxPages = 500, count = 18 } = {}) {
  const seen = new Set();
  const items = [];
  const pages = [];
  let cursor = 0;

  for (let i = 0; i < maxPages; i++) {
    const json = await fetchPostPage(secUid, cookie, cursor, count);
    const list = json.aweme_list ?? [];
    let added = 0;
    for (const a of list) {
      if (!a?.aweme_id || seen.has(a.aweme_id)) continue;
      seen.add(a.aweme_id);
      items.push({ ...normalize(a), source: 'posts' });
      added++;
    }
    const next = json.max_cursor;
    pages.push({ page: i, cursor, got: list.length, added, has_more: json.has_more, next });
    if (!json.has_more || list.length === 0 || added === 0 || String(next) === String(cursor)) break;
    cursor = next;
    await sleep(delayMs);
  }

  return { items, pages };
}
