// 校验 .env 里的 cookie 是否还有效，并检查必需字段是否齐全。
//
// 关于自动提取 cookie：Chrome 144+ 的 autoConnect server（chrome://inspect/#remote-debugging
// 开关）在随机端口上跑，实测 /json/version 和 /json/list 都返回 404 —— 它不提供标准 CDP
// 发现接口，必须走 Chrome 内部的 autoConnect 握手协议。jshook 实现了这个协议，所以
// `browser_attach` 能连上；纯 Node 不依赖 MCP 复现不了。
// 所以这里只做校验，提取仍需人工或通过 jshook。
import { config } from './config.mjs';

const REQUIRED = ['sessionid', 'sessionid_ss', 'sid_tt', 'ttwid', 'odin_tt'];
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

let cookie;
try {
  cookie = config.cookie;
} catch (e) {
  console.log(`✗ ${e.message}`);
  console.log('  复制 .env.example 为 .env，填入 DY_COOKIE');
  process.exit(1);
}

const names = new Set(
  cookie
    .split(';')
    .map((p) => p.trim().split('=')[0])
    .filter(Boolean),
);
const missing = REQUIRED.filter((k) => !names.has(k));
if (missing.length) {
  console.log(`✗ cookie 缺少必需字段: ${missing.join(', ')}`);
  console.log('  从 Chrome DevTools 复制时要把 Cookie 整行都带上，别只复制一部分');
  process.exit(1);
}
console.log(`✓ cookie 字段齐全（${names.size} 个 cookie）`);

// 实测登录态：profile/self 返回 status_code=0 且有 user 即已登录
const url =
  'https://www.douyin.com/aweme/v1/web/user/profile/self/?device_platform=webapp&aid=6383&channel=channel_pc_web&publish_video_strategy_type=2&update_version_code=170400&pc_client_type=1&version_code=170400&version_name=17.4.0&cookie_enabled=true&browser_language=zh-CN&browser_platform=Win32&browser_name=Chrome&browser_version=159.0.0.0&browser_online=true&engine_name=Blink&engine_version=159.0.0.0&os_name=Windows&os_version=10&platform=PC';

try {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', Referer: 'https://www.douyin.com/', Cookie: cookie } });
  const text = await res.text();
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    console.log(`✗ 响应不是 JSON（HTTP ${res.status}），cookie 可能已失效或触发了风控`);
    process.exit(1);
  }
  if (j.status_code !== 0 || !j.user) {
    console.log(`✗ 未登录（status_code=${j.status_code}）。请重新从浏览器复制 cookie`);
    process.exit(1);
  }
  console.log(`✓ 已登录：${j.user.nickname ?? '(无昵称)'}（uid ${j.user.uid ?? '?'}）`);
  console.log(`  粉丝 ${j.user.follower_count ?? 0} / 作品 ${j.user.aweme_count ?? 0}`);
  console.log(`  你的 sec_uid: ${j.user.sec_uid ?? '?'}`);
  console.log('');
  console.log('  注意：DY_SEC_UID 要填「要分析的那个用户」的 sec_uid，不是你自己的。');
} catch (e) {
  console.log(`✗ 请求失败：${e.message}`);
  process.exit(1);
}
