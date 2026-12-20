# dy_analysis_by_boost

抓取抖音用户的**推荐 tab 或作品列表** → 建 tag 画像 → 本地检索/推荐引擎。

不需要 GPU、不需要下模型。唯一依赖是 `abogus`（给作品接口签名，MIT、零依赖）。

## 快速开始

```bash
git clone <repo> && cd dy_analysis_by_boost
pnpm install                  # 只有一个依赖 abogus
pnpm test
```

### 配置 cookie

三个接口对签名的要求不同（实测）：

| 接口 | 签名 | 备注 |
|---|---|---|
| `familiar/recommend/feed`（推荐 tab） | 不需要 | 但主页有作品的用户返回空 |
| `search/item`（搜索） | 不需要 | 结果在 `data[].aweme_info` |
| `aweme/post`（作品列表） | **需要** | 缺 `uifid` 报 `Uifid Not Found`，缺 `x-secsdk-web-signature` 报 `Signature Not Found`，由 `abogus` 生成 |

三者都**必须带登录 cookie**（不带返回空列表 / `status_code=2483`）。

1. 登录 `douyin.com` → F12 → Network → 刷新页面
2. 任意一个 `douyin.com` 请求 → Request Headers → 复制 `Cookie` **整行**
3. 写进 `.env`：

```bash
cp .env.example .env
# 编辑 .env：DY_COOKIE=<粘贴整行>，DY_SEC_UID=<目标用户主页 URL 里 /user/ 后面那段>
node src/check-cookie.mjs        # 校验字段齐全 + 实测是否已登录
```

必需 cookie：`sessionid` `sessionid_ss` `sid_tt` `ttwid` `odin_tt` `UIFID`（`UIFID` 作品接口签名要用）。`check-cookie.mjs` 会逐个检查并在缺失时明确报错。

cookie 过期（`sid_guard` 一般一年）或换账号时重做一次即可。

> 为什么不做自动登录 / 自动提取 cookie：扫码登录要 `sign`/`qs`/`p_no`/`msToken`/`bd-ticket-guard` 全套签名，风控 4031、前端发版即失效；读 Chrome cookie 数据库撞上 App-Bound Encryption（`v20`）且是木马典型手法；CDP autoConnect 要 Chrome 144+、开调试开关、每次点 Allow、只能连默认 profile。**为省一次复制粘贴不值得**，而且 fetch 反正都走纯 HTTP 协议，不依赖浏览器。

### 目标用户 sec_uid

打开目标用户主页，URL 里 `/user/` 后面那一整串：

```
https://www.douyin.com/user/MS4wLjABAAAA<这里换成目标用户的 sec_uid>
                            ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
```

提交到公开仓库前请确认：README 和各文档里没有真实 sec_uid、昵称、cookie 值。

## 用法

```bash
# 0. 校验 cookie
node src/check-cookie.mjs            # 字段齐全 + 实测登录态

# 1. 抓数据（自动选源）
node src/cli.mjs fetch              # 先试推荐 tab，空则自动改抓作品列表
node src/cli.mjs posts              # 强制走作品列表（跳过推荐 tab 试探）

# 2. 看画像
node src/cli.mjs persona              # 可读画像（核心tag/兴趣面/消费形态/作者集中度）
node src/cli.mjs persona --json       # 同时存 data/persona-<sec_uid>.json
node src/cli.mjs profile --n=30       # 只要 tag 权重

# 3. 扩召回（都需要 cookie）
node src/facet-recall.mjs             # 按兴趣面搜，每个面用自己的 top tag
node src/negatives-batched.mjs        # 按搜索词分批的难负例（评估要用）

# 4. 推荐
node src/cli.mjs discover --rank=supervised   # 搜 + 监督排序 + 自检数字
node src/cli.mjs search "<tagA> <tagB>"   # 本地库内检索

# 5. 报告
node src/report.mjs                   # → data/report-<sec_uid>.md

# 6. 评估
node src/eval-generalize.mjs          # 按批留出的泛化评估（需要 negatives-batched）
```

## 目录

```
src/
  check-cookie.mjs      校验 cookie 字段 + 实测登录态
  fetch.mjs             抓推荐 tab（翻页 + 去重 + 字段扁平化）
  posts-http.mjs        抓作品列表（abogus 签名 + 全量翻页）
  search.mjs            抖音搜索接口（带退避重试）
  engine.mjs            TF-IDF 向量 / 余弦 / 画像质心 / 兴趣面聚类
  supervised.mjs        char ngram + 逻辑回归（零依赖手写 SGD）+ 按批留出
  persona.mjs           用户画像
  evaluate.mjs          切分 + Recall/NDCG + 随机基线
  eval-generalize.mjs   按批留出的泛化评估
  negatives-batched.mjs 抓分批难负例
  facet-recall.mjs      按兴趣面扩召回
  report.mjs            生成 Markdown 报告
  kuairec.mjs           KuaiRec 数据集加载（对照用）
test/                   4 个测试文件，pnpm test 全绿
```

## License / 数据来源

- 代码：MIT License（见 `LICENSE`），Copyright (c) 2026 vmoranv。
- KuaiRec 数据集（对照用）：Zenodo 10.5281/zenodo.18164998，CC BY-SA 4.0。
- 抓取的是公开可见的推荐内容，请遵守平台条款，仅用于个人分析。
