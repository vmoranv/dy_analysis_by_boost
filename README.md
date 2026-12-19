# dy_analysis_by_boost

抓取抖音某用户主页「推荐」tab → 建 tag 画像 → 本地检索/推荐引擎。

零依赖（Node 22+ 自带能力），不需要 GPU、不需要下模型。

## 快速开始

```bash
git clone <repo> && cd dy_analysis_by_boost
pnpm install                  # 零依赖，只为生成 lockfile
pnpm test                     # 确认环境正常
```

### 配置 cookie

推荐接口 `familiar/recommend/feed` 和搜索接口 `search/item` **都不需要 `a_bogus` 签名，但必须带登录 cookie**（不带返回空列表 / `status_code=2483`）。所以只需要一次性拿到 cookie。

1. 登录 `douyin.com` → F12 → Network → 刷新页面
2. 任意一个 `douyin.com` 请求 → Request Headers → 复制 `Cookie` **整行**
3. 写进 `.env`：

```bash
cp .env.example .env
# 编辑 .env：DY_COOKIE=<粘贴整行>，DY_SEC_UID=<目标用户主页 URL 里 /user/ 后面那段>
node src/check-cookie.mjs        # 校验字段齐全 + 实测是否已登录
```

必需 cookie：`sessionid` `sessionid_ss` `sid_tt` `ttwid` `odin_tt`。`check-cookie.mjs` 会逐个检查并在缺失时明确报错。

cookie 过期（`sid_guard` 一般一年）或换账号时重做一次即可。

> 为什么不做自动登录 / 自动提取 cookie：扫码登录要 `sign`/`qs`/`p_no`/`msToken`/`a_bogus`/`bd-ticket-guard` 全套签名，风控 4031、前端发版即失效；读 Chrome cookie 数据库撞上 App-Bound Encryption（`v20`）且是木马典型手法；CDP autoConnect 要 Chrome 144+、开调试开关、每次点 Allow、只能连默认 profile。**为省一次复制粘贴不值得**，而且剩下的 fetch 反正都走纯 HTTP 协议，不依赖浏览器。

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

# 1. 抓取主页推荐 tab（约 114 条，8 页）
node src/cli.mjs fetch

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
node src/diag-variance.mjs            # 方差分解，约 10 分钟（实验脚本）
```

## 目录

```
src/
  check-cookie.mjs      校验 cookie 字段 + 实测登录态
  fetch.mjs             抓推荐 tab（翻页 + 去重 + 字段扁平化）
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

实验脚本（不是日常流程，跑之前要满足前置条件）：

| 脚本 | 用途 | 前置数据 | 结论 |
|---|---|---|---|
| `src/compare-modes.mjs` | 单质心 vs 多兴趣簇画像 | `data/negatives-<sec_uid>.json`（旧版无分批） | 多画像无效 |
| `src/compare-supervised.mjs` | JS 监督实现 vs sklearn | 同上 | 两者一致 |
| `src/diag-variance.mjs` | 方差分解（batch vs seed） | `data/negatives-batched-<sec_uid>.json` | batch 占 67% |

前两个依赖**已废弃的旧版负例池**，当前流程生成的是 `negatives-batched-*`；按原样跑会报缺文件。
它们都是调研留档，保留是为了可复现结论，日常用不到。

## 关键结论

**最终方案是 char 2-4gram TF-IDF + 逻辑回归**，零依赖、无需 GPU。

实测示例（示例值，随负例批次数变化；下面的数字来自不同批次数的两次运行，不可直接横比）：

| 方案 | R@20 | 备注 |
|---|---|---|
| TF-IDF 质心 | 0.050 | 无参数基线 |
| **LR char ngram** | **0.513±0.102（12 批）/ 0.592±0.079（7 批）** | 按批留出，batches 数不同 |
| 冻结 bge embedding（small/base/m3） | 0.11-0.14 | 自监督口径 |
| bge + LoRA 自监督微调 | 0.140±0.116 | 自监督口径 |
| bge + LoRA 监督对比微调 | 0.100（换批后泛化崩溃） | 自监督口径 |

> 自检 R@20 对负例批次数敏感：留 1 批时训练集占比随批次数变化（7 批 → 96/109，12 批 → 181/198），
> 批次数少则训练集占比大、分数偏高。跑 `src/eval-generalize.mjs` 看你自己数据上的数字。

- **通用句向量在这个任务上无效**：bge-m3（1024维）和 bge-small（512维）冻结质心都是 0.110，模型规模无帮助。原因是抖音 hashtag 是离散符号（`#<tagA>` `#<tagB>` `#<tagC>`），通用语料里没有对应语义。
- **评估口径决定结论**：负例共享引流话术（"感谢抖音" "原来…才是抖音…"），同一批负例既训练又评估时，分类器学到的是句式指纹而非内容偏好。全量训练口径虚高到 0.670，按批留出才接近真实（约 0.51–0.59，取决于批次数）。
- **方差 67% 来自「留出哪一批」**。承载正类核心信号的批次一旦被留出，R@20 掉到 0.390。单轮数字不可信，必须看均值±sd。

## 已知局限

- **推荐 tab 只有约 114 条**，且不是时间序列——是抖音一次返回的排序结果，末尾常是长尾杂项。
- **88% 的 tag 只出现 1 次**。画像能说「喜欢某类梗向内容」，说不出「具体喜欢什么」。
- **别人的推荐 tab 拿不到数据**：抓其他用户 sec_uid 返回 0 条，该接口只对特定用户有数据。
- **搜索无签名时只有第一页**（`offset>0` 返回空），候选池靠多 tag 累积；连续搜会限流，每个 tag 间隔 3-5 秒。
- **只在一个用户上验证过**。兴趣多元的用户可能需要重新评估方法。

## License / 数据来源

- 代码：MIT License（见 `LICENSE`），Copyright (c) 2026 vmoranv。
- KuaiRec 数据集（对照用）：Zenodo 10.5281/zenodo.18164998，CC BY-SA 4.0。
- 抓取的是公开可见的推荐内容，请遵守平台条款，仅用于个人分析。
