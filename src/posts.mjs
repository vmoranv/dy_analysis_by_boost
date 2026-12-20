// 从用户主页 DOM 抓作品列表（作品接口 aweme/post 需要 a_bogus 签名，纯 HTTP 拿不到；
// 但作品已渲染在页面上，直接从 DOM 抽取即可）。
//
// 依赖 jshook MCP 的 browser_attach（autoConnect），纯 Node 无签名复现这条路不通。
// 用法：先打开目标用户主页 https://www.douyin.com/user/<sec_uid>?showTab=post
//       然后让 agent 用 page_evaluate 跑 extractFromDom() 里的代码，把结果写入 data/<sec_uid>.json
//
// 这个模块提供的是「从 DOM 文本解析成标准 item 结构」的纯函数，不含浏览器操作。

/** 从作品卡片链接文本里抽 desc 和 hashtag。DOM 里形如：
 *  "置顶\n69.8万\n\n祝陈泽生日快乐 恭喜钢牙夺冠#陈泽 #陈泽杯"
 */
export function parseCard(href, text) {
  const id = href.split('/video/')[1]?.split('?')[0]?.split('#')[0] ?? '';
  const lines = (text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
  // 最后一行通常是 desc（前面是「置顶」「点赞数」）
  const desc = lines[lines.length - 1] ?? '';
  const tags = [...desc.matchAll(/#([^\s#]+)/g)].map((m) => m[1]);
  return {
    aweme_id: id,
    desc,
    tags,
    author: '',
    author_sec_uid: '',
    duration: 0,
    create_time: 0,
    digg_count: 0,
    play_count: 0,
    source: 'post',
  };
}

/** 在页面里执行的抽取代码（作为字符串，交给 page_evaluate）。 */
export const DOM_EXTRACT_CODE = `JSON.stringify((()=>{
  const links=[...document.querySelectorAll('a[href*="/video/"]')];
  const seen=new Set();
  const out=[];
  for(const a of links){
    const href=a.getAttribute('href')||'';
    const id=href.split('/video/')[1]?.split('?')[0]?.split('#')[0]||'';
    if(!id||seen.has(id))continue;
    seen.add(id);
    const text=(a.innerText||'').replace(/\\u00a0/g,' ');
    const lines=text.split('\\n').map(s=>s.trim()).filter(Boolean);
    const desc=lines[lines.length-1]||'';
    const tags=[...desc.matchAll(/#([^\\s#]+)/g)].map(m=>m[1]);
    out.push({aweme_id:id,desc,tags,text});
  }
  return {count:out.length,items:out};
})())`;
