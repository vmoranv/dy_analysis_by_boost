/**
 * 从作品卡片链接文本里抽 desc 和 hashtag。DOM 里形如：
 *  "置顶\n69.8万\n\n祝陈泽生日快乐 恭喜钢牙夺冠#陈泽 #陈泽杯"
 */
export function parseCard(href, text) {
  const id = href.split('/video/')[1]?.split('?')[0]?.split('#')[0] ?? '';
  const lines = (text ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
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

/** 单次抽取（不滚动），用于已经加载好的页面 */
export const DOM_EXTRACT_CODE = `(function(){
  const NL=String.fromCharCode(10);
  const links=[...document.querySelectorAll('a[href*="/video/"]')];
  const seen=new Set();const out=[];
  for(const a of links){
    const href=a.getAttribute('href')||'';
    const id=href.split('/video/')[1]?.split('?')[0]?.split('#')[0]||'';
    if(!id||seen.has(id))continue;seen.add(id);
    const lines=(a.innerText||'').replace(/\\u00a0/g,' ').split(NL).map(s=>s.trim()).filter(Boolean);
    const desc=lines[lines.length-1]||'';
    const tags=[...desc.matchAll(/#([^\\s#]+)/g)].map(m=>m[1]);
    out.push({aweme_id:id,desc,tags,author:'',duration:0,create_time:0,digg_count:0,play_count:0,source:'post'});
  }
  return JSON.stringify({count:out.length,items:out});
})()`;

/**
 * 全量抓取用户作品（尽力而为）。
 *
 * 背景：作品接口 /aweme/v1/web/aweme/post/ 需要 a_bogus 签名，纯 HTTP 拿不到。
 * 页面内 fetch 第一页能成功（webmssdk 自动注入签名），但改 max_cursor 后签名失效，
 * 第二页返回 0。逆向签名生成器在 webpack 闭包里，成本高。
 *
 * 所以采用「滚动 + DOM 采集」：反复滚到底，每次抽取已渲染的作品链接，合并去重，
 * 直到条数不再增长。能拿多少拿多少（实测某用户只能渲染 22 条，受登录态/风控限制）。
 *
 * 用法（agent 操作）：
 *   1. 打开 https://www.douyin.com/user/<sec_uid>?showTab=post
 *   2. page_evaluate 执行 SCROLL_AND_COLLECT_CODE（异步，内部会滚动+等待）
 *   3. 把结果通过 stdin/文件传给 save-posts.mjs
 */
export const SCROLL_AND_COLLECT_CODE = `(async function(){
  const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
  const NL=String.fromCharCode(10);
  const collect=()=>{
    const links=[...document.querySelectorAll('a[href*="/video/"]')];
    const seen=new Set();const out=[];
    for(const a of links){
      const href=a.getAttribute('href')||'';
      const id=href.split('/video/')[1]?.split('?')[0]?.split('#')[0]||'';
      if(!id||seen.has(id))continue;seen.add(id);
      const lines=(a.innerText||'').replace(/\\u00a0/g,' ').split(NL).map(s=>s.trim()).filter(Boolean);
      const desc=lines[lines.length-1]||'';
      const tags=[...desc.matchAll(/#([^\\s#]+)/g)].map(m=>m[1]);
      out.push({aweme_id:id,desc,tags,author:'',duration:0,create_time:0,digg_count:0,play_count:0,source:'post'});
    }
    return out;
  };
  const scroller=document.querySelector('.route-scroll-container')||document.querySelector('[class*=route-scroll]')||document.scrollingElement;
  let stagnant=0,prev=0;
  const history=[];
  for(let i=0;i<20;i++){
    if(scroller) scroller.scrollTop=scroller.scrollHeight;
    window.scrollTo(0,document.body.scrollHeight);
    await sleep(1200);
    const items=collect();
    history.push(items.length);
    if(items.length>prev){prev=items.length;stagnant=0;}else stagnant++;
    if(stagnant>=3&&i>=2)break;
  }
  return JSON.stringify({rounds:history.length,history,final:prev,items:collect()});
})()`;
