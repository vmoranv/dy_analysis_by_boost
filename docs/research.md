# 抖音推荐与搜索系统调研、工程决策依据

本文档记录本项目（单用户抖音主页「推荐」tab 抓取 + 本地 TF-IDF 画像检索）的调研结论与取舍依据，供后续修改引擎、评估协议、数据源时查阅，避免重复调研。

**重要区分**：字节的**推荐**链路和**搜索**链路是两套不同系统，不要混为一谈。

- **推荐**（feed）：streaming VQ 召回（2501.08695）+ STCA 长序列排序（2511.06077）
- **搜索**：UBASE 底座（2608.30607）+ HyFormer 排序（2601.12681）+ DME 多模态 embedding（2608.02148）

本项目同时涉及两者：抓的是推荐 tab 的产出，做的是搜索式的本地检索。

## 1. 实测结论（本地实测，未复核）

**主页推荐 feed**：`GET /aweme/v1/web/familiar/recommend/feed/`

- 不需要 `a_bogus` / `msToken` 签名（与网上多数资料相反）。
- 必须带登录 cookie；不带 cookie 返回空列表。
- 翻页游标 `max_cursor` 0 → 18 → … → 126，实得 114 条去重视频。

**按 tag 搜索**：`GET /aweme/v1/web/search/item/`

- 同样不需要签名，必须 cookie（不带返回 `status_code=2483`）。
- 结果在 `data[].aweme_info`，**不在** `aweme_list`（后者恒为空）；`data[].type=1` 为视频卡片。

**规模**：单用户样本百级到千级视频，不是亿级。这一条决定了下面几乎所有取舍。

## 2. 论文结论（arXiv 编号与标题已于 2026-12 核对）

### 2.1 STCA / RLB / 长序列外推 — arXiv 2511.06077（WWW 2026）
*Make It Long, Keep It Fast: End-to-End 10K Long User Behavior Sequence Modeling for Billion-Scale Douyin Recommendation*

- **STCA**：只用候选视频做唯一 query，对全部历史做 cross-attention，砍掉历史自注意力，复杂度 O(L²) → O(L)。多层堆叠时把每层输出与 target embedding 拼接再融合。
- **RLB（Request Level Batching）**：同请求多候选共享一次用户侧历史编码。带宽降 77%（L=512）/ 84%（L=2k），训练吞吐 2.2×（加 kernel 优化 5.1×），可训练序列长度约 8×。
- **Train Sparsely / Infer Densely**：训练平均长度 ~2k，推理 10k，外推比 5×。**保留最近 L 个行为（时间后缀）最优，随机采样无收益**。
- 基线为 RankMixer + 单层 target attention + TWIN(10k)；本文去掉 TWIN(10k) 仍胜出。离线 finish AUC +0.49%、NLL -1.16%。10k 时 FLOPs：STCA 21.06 GFLOPs vs Transformer 236.26 GFLOPs。
- 线上（抖音 + 极速版，一个月全量 A/B）：finish +3.35%、停留时长 +0.93%、评论 +1.57%、点赞 +1.83%、30 日活跃 +0.12%；低活用户 finish +5.5%。成本：去掉 TWIN 后 GPU +33%、CPU -16%，净约 +17%。
- scaling law：序列长度与序列模块容量均单调增益。

### 2.2 Streaming VQ Retriever — arXiv 2501.08695
*Real-time Indexing for Large-scale Recommendation by Streaming Vector Quantization Retriever*

VQ-VAE 流式索引，item 实时分配到 16K/32K cluster，EMA 更新 codebook；「item first」原则（去掉 L_sim、换 in-batch softmax 的 L_aux）；cluster 均衡 + 热度解耦 + k 路归并排序。已替换抖音/极速版全部主要召回器。EVR 目标 watch time +0.127%、AAH +0.057%、曝光占比 IR +59.4%；索引构建从 HNSW 的 1.5–2h 降到实时，整体更新周期 5–10 分钟。

### 2.3 RankMixer — arXiv 2507.15551
*RankMixer: Scaling Up Ranking Models in Industrial Recommenders*

去掉二次自注意力，换 multi-head token mixing + per-token FFN，Sparse-MoE 扩到 1B 参数。MFU 4.5% → 45%，参数量 ×100 而延迟基本不变；全量 1B 模型活跃天数 +0.3%、App 使用时长 +1.08%。

### 2.4 抖音搜索的其他论文

- **MDL**（KDD'26，[arXiv 2602.07520](https://arxiv.org/abs/2602.07520)）：把场景/任务当 prompt token 统一建模，覆盖单列/双列/站内搜索三场景、20+ 目标，全量上线。
- **LEMUR**（CIKM'26，[arXiv 2511.10962](https://arxiv.org/abs/2511.10962)）：多模态编码器与搜索排序器联合训练 + 记忆库复用历史表示，抖音搜索全量部署。文档侧文本 = 标题 + OCR + ASR + 封面 OCR。
- **SSRA**（AAAI'26，[arXiv 2509.16717](https://arxiv.org/abs/2509.16717)）：短视频搜索相关性 4 级标注数据集 + 半监督合成数据训 embedding，用于抖音双列「搜索增强推荐」过滤不相关视频，CTR +1.45%。
- **SAIL-Embedding**（[arXiv 2510.12709](https://arxiv.org/abs/2510.12709)）：文档侧输入含标题、OCR、ASR、作者名、**标签**，训练时随机 drop 以适配线上缺字段。**HF 上未公开权重**（多处二手文章误传「已开源」）。
- RankMixer 已在抖音**搜索**精排上线（RankMixer-300M），搜索 query-change rate -1.0%。

### 2.5 抖音搜索排序：HyFormer — arXiv 2601.12681（SIGIR 2026）

*HyFormer: Revisiting the Roles of Sequence Modeling and Feature Interaction in CTR Prediction*，抖音搜索团队，已全量部署。

- 传统范式是「先压缩长序列，再做特征交叉」（LONGER → RankMixer），信息流单向且延迟。HyFormer 用 **Global Token** 作序列与异构特征间的共享语义接口。
- 两个机制交替迭代：**Query Decoding**（Global Token 做 query，cross-attention 读序列逐层 K/V）+ **Query Boosting**（RankMixer 式 token mixing 强化跨 query / 跨序列交互）。
- 三条序列：长期搜索点击（上限 3000）、top-50 搜索序列、top-50 feed 序列。70 天日志 / 30 亿样本 / 64 GPU。
- **多序列不合并**：MTGR/OneTrans 按时间戳拼成一条长序列会掉 AUC（另一处口径是 1.2% GMV）。每条序列独立解码，跨序列交互放到 Query Boosting 的统一池里做。
- 线上 A/B（对比已部署的 RankMixer）：人均时长 +0.293%、完播数 +1.111%、**query 改写率 -0.236%**（负向指标）。

### 2.6 字节搜索引擎底座：UBASE — arXiv 2608.30607（ATC'26）

*UBASE: An AI Search Engine for Trillion-Scale Vector Data Management at ByteDance*

- 2016 年起是字节搜索基础设施底座：7000+ 集群 / 300 PB 索引数据 / 最大单集群近 1 万亿条高维向量。
- 从文本搜索引擎演进成统一 AI 搜索系统：**向量检索 + 词法匹配 + 谓词过滤**。
- **SymRaBitQ**：对称量化，有理论保证，允许直接在量化空间建索引而不保留全精度副本 → 索引内存 -80%。
- **混合存储引擎**：内存 / 混合 / SSD 三档 + 记录级缓存，用内存换延迟。吞吐 3×，服务成本最多 -99.4%。
- 配套的 OpenSearch 社区工作：DiskANN Vamana 图索引（磁盘版 + 内存版双模）、RaBitQ 径向过滤、存算分离上做 k-NN。生产数据：QPS 5.5×、P99 延迟 -70%、总成本 -80%。

### 2.7 其他（仅读摘要，未读全文）
- arXiv 2609.39327 *Generative End-to-end Ad Retrieval at Douyin*（GEAR）：BasisVQ 正交基重参数化防表征坍缩 + prefix-aware BasisRQ + 上下文条件 reranking 解决 item 碰撞；抖音广告，亿级 DAU。
- arXiv 2608.02148 *Douyin Multimodal Embedding Model Technical Report*（DME）：两阶段对比预训练 + 隐空间证据推理 + 跨条件重建；MMEB-v2 2B/9B 得 74.8/78.4；线上搜索 LT +0.1%。
- arXiv 2609.08443 *SequenceO1*（RecSys'26 Industry）：100K 序列，压缩-再推理。Sketch Attention 用可学习 prototype 压成定长用户表征，STCA 分别建模最近 10K 后缀与 sketch；低秩缓存 + FlashSA。
- arXiv 2609.01240 *From Language to Behavior: Scaling Sequence Transformers ... with Rec-Native Designs*（ReST）：dual-gated attention + 旋转位置/时间编码；重编码器 + 轻 cross decoder、projection-free KV。**注意：实验平台是广告系统，非抖音推荐 feed**；线上 AUC +1.31%、核心收入指标 +11.93%（50ms P99 内）。
- arXiv 2609.24430 *What Makes a Good Semantic ID for Generative Recommendation? A Reproducibility Study*（SIGIR-AP 2026）：SID 设计效果非单调，**没有普适最优**，RQ-VAE / OPQ 跨数据集表现不一致，扩 backbone 或 SID 长度也不总是有益。
- 外部参考（未核对全文）：SIM arXiv 2006.05639、TWIN-V2 arXiv 2407.16357（快手）。

## 3. 哪些能落地、哪些不能

| 结论 | 出处 | 本项目处置 |
|---|---|---|
| 候选做 query、历史做 K/V（STCA 思想） | 论文原文 | **采用**。百条样本下退化为「画像 = 全部行为向量质心」——单 query attention 与质心几乎等价（此退化是工程推断） |
| 时间后缀优于随机采样 | 论文原文 | **仅对行为序列成立**。推荐 tab 不是时间序列而是抖音一次排序的结果，末尾常是长尾杂项，**评估改用随机留出**（见 §5.5） |
| 稀有 tag 高权重（TF-IDF）≈ 热度解耦 | 论文原文有热度解耦；TF-IDF 是等价的工程推断 | **采用** |
| Streaming VQ / RQ-VAE / 语义 ID | 论文原文 | **不采用**。16K cluster 对千级 item 是每簇约 0.007 条；2609.24430 指出无普适最优、codebook 质量强依赖数据量 |
| RankMixer | 论文原文 | **不采用**。其价值是「1B 参数不掉延迟」，本地无此约束 |
| 多序列不合并（HyFormer） | 论文原文 | **实现了但无效**。见 §3.1 |
| 预训练 embedding / 双塔 | 论文原文（DPR 1k 下限、ReContriever 128 条） | **未采用**。114 条 + 离散 hashtag，通用语义空间里 `#原神` 这类词语义弱；实测监督学习已够（§5.7） |
| SymRaBitQ / Vamana / 混合存储（UBASE） | 论文原文 | **不适用**。解决万亿级向量的内存问题；本项目 273 条候选暴力余弦即可 |
| 绝对增益数字（+0.3%~3%） | 论文原文 | **不可迁移**。那是千万级流量的统计显著性门槛 |
| RLB / kernel 优化 / 外推训练 | 论文原文 | **不适用**。本地无分布式训练、无延迟预算 |

### 3.1 多兴趣簇画像：实现了，但对这个用户无效

HyFormer（arXiv 2601.12681）实测「把多条异质序列合并成一条会掉 AUC（另一处口径是 1.2% GMV）」，
因此推测：把「<tagA>」「<tagB>」「<tagC>」「<tagD>」压成单个质心是同类错误。

`engine.mjs` 实现了两种多画像方案（`clusterProfiles` 贪心种子 + `kmeansProfiles` k-means，
融合用 `recommendMulti` 的 max/sum），`src/compare-modes.mjs` 做 20 seed 对照：

| 方案 | 实际簇数 | R@20 |
|---|---|---|
| single 质心 | 1.0 | 0.530±0.094 |
| greedy k=4 | 4.0 | 0.530±0.094 |
| kmeans k=3 | 2.1 | 0.530±0.094 |
| kmeans k=10 | 2.7 | 0.525±0.092 |

**全部与单质心相同（差 ≤0.005）。** 诊断原因：k-means 在这 114 条上只能聚出 1 个簇
（93/94 条同簇），因为该用户的推荐 tab 本身就是单一同质簇，不存在可分的多兴趣面。
top20 结果与单质心 100% 重叠。

结论：不是实现有问题，是**这个用户的数据里没有多兴趣结构**。代码保留（对多兴趣用户
有价值），但不要指望它在当前数据上提点。

## 4. 向量方案选型

- **不用 VQ / 语义 ID**：千级 item 配 16K–32K codebook，每簇不足 0.01 条，量化只会丢信息；且 2609.24430 表明 codebook 效果高度依赖数据量、跨数据集不稳定。
- **用 TF-IDF + 余弦相似度**：无需训练、可解释、可直接反查 tag 用于回搜抖音；稀有 tag 自动获得高权重，天然实现热度解耦；样本百级时无需降维或预训练 embedding。
- **未验证的方向**：本地 embedding（如 BGE-small）把「tag1 tag2 tag3」编码成向量。114 条样本下能否胜过 TF-IDF 尚无证据。

## 5. 评测协议

### 5.1 数据集对比

| 数据集 | 规模 | 侧信息 | License | 可用性 |
|---|---|---|---|---|
| 2019 字节 ICME 竞赛 | ~7 万用户 / 1000 万+ 交互 | title/audio/video/face **全是脱敏 embedding，非原始文本** | 无公开 license，比赛规则禁外部数据；2019-04-09 已关闭、链接失效 | **不可用** |
| KuaiRec | small 1,411×3,327（密度 99.6%）；big 7,176×10,728 | caption（含 #hashtag）、topic_tag、三级类目名、manual_cover_text | CC BY-SA 4.0（Zenodo 18164998） | 可用 |
| KuaiRand | 27K 用户 / 32M 视频 / 3.2 亿交互 | 12 种反馈 + 时间戳；`video_features_basic.tag`，另有 captions CSV | CC BY-SA 4.0（Zenodo 10439422 / 18159199） | 可用 |
| MicroLens-100K | 100K 用户 / 19,738 视频 / 719,405 交互 / 15,580 tag | 标题、封面、评论、原始视频 | 仅学术，禁改禁二次分发 | 可用（受限） |
| Tenrec | 5M 用户 / 1.4 亿点击 | 仅 video_category，无标题描述，时间戳已移除 | CC BY-NC-SA 4.0 | **不适合** |

附注：GitHub `gao793583308/Practice-Recommendation-Algorithms` 只实现 FM/DeepFM/xDeepFM（like AUC 0.9456、finish 0.7498），无召回无 tag 画像；GitHub 上的 MiniRec 是 LLM 推荐的 RL 数据选择框架，不是数据集。

### 5.2 指标

- Recall@K = 命中的相关物品数 / 该用户全部相关物品数。
- NDCG@K = DCG@K / IDCG@K，位置 i 折损 1/log2(i+1)。
- MicroLens 协议：leave-one-out，最后一条测试、倒数第二条验证、其余训练，HR@10/20 + NDCG@10/20，训练用 in-batch softmax。

### 5.3 为什么用全库排序

常见的「1 正 + 99 均匀负样本」再算 HR/NDCG 已被 Krichene & Rendle 2020（doi 10.1145/3535335）证明与全库排序不一致；RecSys'23 缺陷综述建议全库排序。千级 item 全库排序成本可忽略，直接全库排。

### 5.4 单用户冷启动评估

无成熟协议，取三条替代路径：

- (a) SCTR（doi 10.1145/3701716.3715461）：证明单用户数据 + LLM 可行，用 GAUC；但明确指出对 unseen item 差、对 seen item 好——本项目目标恰恰是 unseen item，故仅作参考。
- (b) *On Reducing User Interaction Data for Personalization*（doi 10.1145/3600097）：留出该用户 20% 交互作 ground truth，在全物品库 Ω\H 上排序，算 Recall@20/50、NDCG@100。**本项目采用此路径**。
- (c) arXiv 1801.10182：把 personalization 定义为单用户局部损失 vs 全局损失的权衡。

### 5.5 负例池选型：易负例测不出模型能力，必须用难负例

| 负例来源 | 规模 | 与正例共享 tag | 质心 R@20 | 监督 R@20 | 结论 |
|---|---|---|---|---|---|
| KuaiRec（快手内容） | 500 | 16 / 722 tag | 0.40 | — | **假高分**。跨平台 tag 几乎不交集，任务退化成「二分」 |
| 无关主题（钓鱼/家常菜/广场舞…） | 159 | 6 / 159 条 | 0.73 | 0.835 | **易负例**。质心就能高分，区分不出模型好坏 |
| discover 共享 tag（同域抖音） | 206 | 206 / 206 条 | **0.133** | **0.713** | **难负例**。这才是真实场景 |
| discover 全部 | 259 | 206 / 259 条 | 0.120 | 0.687 | 同上 |

**关键教训**：早先用「无关主题」负例得出「TF-IDF 质心 R@20=0.53，够用了」是错误结论。
换成同域难负例后质心掉到 0.13，而监督学习是 0.71——**5.4 倍**。
易负例下任何「会区分主题」的方法都能刷高分，掩盖了真实能力差距。

### 5.6 留出方式：time 切分有偏，用 random

推荐 tab 的 114 条**不是时间序列**，是抖音一次返回的排序结果。最后 20 条是长尾杂项
（马戏表演 / 欧乐堡 / 蜡笔小新 / 消逝的光芒），跟前面的主要内容无关——任何引擎都排不上。

实测：`time` 切分 R@50 = 0.15，`random` 切分 R@50 = 0.60。`splitPositives` 由引擎和基线共用
（否则两者对着不同的正例算，基线无意义）。114 条下方差大，单 seed 不可信，所有对比默认跑 20 seed。

### 5.7 监督学习：char ngram TF-IDF + 逻辑回归

`src/supervised.mjs`，零依赖手写 SGD。特征是 char 2-4gram TF-IDF（不是词级）。

**关键：评估口径决定结论。** 见 §5.9 的泛化实验，下面两组数字口径不同，不可混用。

| 方案 | 易负例 R@20 | 难负例 R@20（见过） | 难负例 R@20（按批留出） |
|---|---|---|---|
| word tfidf 质心 | 0.503 | 0.143 | — |
| char(2,4) 质心 | 0.575 | 0.050 | 0.050 |
| **LR char(2,4)** | **0.835** | 0.670 | **0.540** |

- **char ngram 比词级强**：中文短 tag 常是游戏名 / 角色名 / 梗，词级切不出，字面重合更稳。
- **minDf 必须为 1**：实测 minDf=3 会把难负例 R@20 从 0.70 砍到 0.15（很多有判别力的片段只出现 1-2 次）。代价是 `topFeatures` 会被「第N集」这类噪声占满，所以人读时单独用 minDf=3。
- sklearn 交叉验证（`exp/models4.py`）：JS 手写版与 sklearn 结果一致。

### 5.8 学术界的样本量门槛（本项目实测对照）

| 数字 | 含义 | 来源 |
|---|---|---|
| < 100 条 | 稠密检索只剩 few-shot 性质，方差极大 | FewDR 5-shot 掉 23.1%（[2304.05845](https://arxiv.org/html/2304.05845v1)） |
| 128 条 | 强预训练 + 128 条可追平数千条从零训练 | ReContriever（[Findings-ACL'23](https://aclanthology.org/2023.findings-acl.695.pdf)） |
| 1,000 条 | 预训练双塔超过 BM25 的经验下限 | DPR（[EMNLP'20](https://aclanthology.org/2020.emnlp-main.550.pdf)） |
| item2vec 规模 | 音乐 900 万事件 / 商店 37.9 万订单 | [1603.04259](https://arxiv.org/pdf/1603.04259) |

**item2vec 原文的 SVD 基线数据**：热门 2.5k/10k/20k 项上 SVD 85%/80.2%/73.8% vs item2vec 86.4%/82%/77.9%；
10k 低流行度项 SVD 58.4% vs item2vec 68%。**SVD 与 item2vec 在热门项上几乎打平，差距只在长尾**。
本项目 114 条整体都算长尾，但实测 SVD 反而更差（tag SVD-64 R@20=0.477 vs 词级 0.503）——
708 个 tag 里 601 个只出现 1 次，共现矩阵太稀疏，SVD 降维丢信息。Mercari 工程博客也明确说
「日志不多时很难用 item2vec」。

### 5.9 泛化评估：必须按 batch 留出（最重要的方法论教训）

**问题**：负例全部来自「用画像 tag 搜抖音」，共享大量引流话术
（"感谢抖音" "原来…才是抖音…" "为什么…"）。`topFeatures` 实证权重最大的特征是
`"ar"` `"is"` `"都没"` `"了一个"` `" 为什么"`——**不是内容特征，是负例池的分布指纹**。
分类器学的是「有没有这些句式」，不是「内容合不合口味」。

`src/negatives-batched.mjs` 给每条负例打上 `batch`（来自哪个搜索词），
`src/eval-generalize.mjs` 按 batch 留出。**评估池固定为全部 198 条难负例**，
唯一变量是「训练时见没见过这批」——这样两个模式才可比。

| 方案 | 模式 A（训练=评估） | 模式 B（按批留出） | 落差 |
|---|---|---|---|
| LR char ngram | 0.670±0.075 | **0.540±0.121** | 0.130 |
| TF-IDF 质心 | 0.050±0.032 | 0.050±0.032 | 0.000 |

- **LR 有真实泛化能力**：0.670 → 0.540，只掉 0.130，远好于「只是记住负例」。
- **质心无泛化可言**：两个模式都是 0.050（它根本不用负例训练，所以两个模式必然相同）。
- **LR 在两个口径下都碾压质心**（0.540 vs 0.050，10.8 倍），这个相对结论是稳的。

**方差分解**（`src/diag-variance.mjs`，5 seed × 12 batch）：

| 方差来源 | sd | 占比 |
|---|---|---|
| batch（留出哪一批） | 0.099 | **67%** |
| seed（正例怎么切） | 0.054 | 20% |

**这不是噪声，是结构性的**：批次 tag 在正例中出现越多，留出它时掉得越狠。

| 留出批次 | 其 tag 在正例出现次数 | 模式 B R@20 |
|---|---|---|
| <tagA> / <tagB> | 7 / 22 | 0.670 / 0.660 |
| <tagC>（最高频） | 34（最多） | **0.390** |
| <tagD>（最低频） | 5（最少，且与正例仅共享 2 tag） | **0.360** |

承载正类核心信号的批次一旦被留出，模型就失去主要判别依据。
所以**单次留出的自检数字不可信**（实测能低到 0.250），必须多轮轮转看均值±sd。

**生产口径**（`src/cli.mjs discover --rank=supervised`）：
默认留 1 批、跑 12 轮自检，输出 `0.513±0.102`（单轮 0.400–0.650）。
这个数字才是面对新候选的真实期望；全量训练口径的 0.670 是「记住负例」。

**踩过的坑（评估设计）**：
1. 第一版让评估池只含被留出的那一批（20 条），池子比模式 A（198 条）小得多，
   导致质心模式 B 0.381 反而高于模式 A 0.050——**池子大小不一致，两个模式不可比**。
   固定评估池后才得到正确数字（质心两模式都是 0.050，它不用负例训练，本该相同）。
2. 第一版自检用 `items.slice(-20)`（time 切分）+ 候选池只有 48 条，
   得到 0.250，误以为是模型崩了。改成 random 切分 + 固定池后对上 eval-generalize 的 0.540。

### 5.10 embedding 与微调：全部实测无效

零训练 embedding（`exp/embed.py`，难负例 173 条，20 seed）：

| 模型 | 质心 R@20 | +LR R@20 |
|---|---|---|
| bge-small-zh (512d) | 0.143 | 0.605 |
| bge-base-zh (768d) | 0.113 | 0.665 |
| bge-m3 (1024d) | 0.128 | 0.635 |
| Qwen3-0.6B | 0.120 | 0.280 |
| **char(2,4)+LR** | — | **0.890** |

**模型规模无帮助**：bge-m3 冻结质心 0.110 与 bge-small 0.110 完全一样。
原因是抖音 hashtag 是离散符号（`#<tagA>` `#<tagB>` `#<tagC>` `#<tagD>`），
通用语料里没有对应语义，只能靠字面，而字面重合在同域难负例里区分不出「该用户」。

**LoRA 自监督微调**（`exp/lora.py`，tag 子集 → 完整文档）：R@20=0.140±0.116，
相对冻结 0.110 提升 +0.030，**方差是提升的 4 倍**，统计上无效。
12 组超参扫描（`exp/lora_grid.py`）最佳单 seed 0.300 跨 seed 复现不出来。
bge-m3 同配置 0.130±0.051，同样无效。

**LoRA 监督对比微调**（`exp/lora_supcon.py`，history 互为正例 / 难负例为负例）：
表面上 R@20 从 0.117 拉到 0.617（5 倍），但 `exp/lora_supcon_check.py` 的泛化检验显示
「负例见过 0.750 → 没见过 0.100」，**崩溃**。相比之下 LR 是 0.810 → 0.280。
两者都崩，LoRA 崩得更彻底，**没有采用价值**。

**结论**：114 条样本下 `src/supervised.mjs`（char ngram + LR）是唯一实测有效且泛化可用的方案。
不需要 GPU、不需要下模型、零依赖。

## 6. 踩过的坑

1. **中文二元组做索引产出跨词边界假词**（「章鱼」「抽象」「虎纹」）。这些假词进了画像并被拿去搜抖音，搜回 20 条完全无关内容。修正：索引侧只出 hashtag / #标签 / ASCII 词；中文二元组与整串 CJK 只用于查询侧。
2. **搜索结果字段**：在 `data[].aweme_info` 而非 `aweme_list`（恒为空）；`data[].type=1` 是视频卡片。
3. **签名与登录态**：推荐 feed 与搜索都**不需要** `a_bogus`（与网上多数资料相反），但都**必须** cookie——不带 cookie 分别返回空列表 / `status_code=2483`。
4. **搜索无签名时只有第一页**：`offset>0` 返回空。候选池只能靠多 tag 累积。
5. **连续搜索会被限流成空结果**：实测 12 个 tag 有 8 个返回空。`searchAll` 加了退避重试，discover 每个 tag 间隔 3–5 秒。
6. **KuaiRec small_matrix 密度 99.6%**：「矩阵外的视频」对所有用户是同一批，5 个用户的负例池完全相同。负例必须按 `watch_ratio < 0.5` 取。
7. **别人的推荐 tab 拿不到数据**：抓了钓鱼/家常菜/广场舞三个账号的 sec_uid，全部返回 0 条。该接口只对特定用户有数据。
8. **监督学习的数据泄漏**：第一版在训练集上打分，留出的正例就在训练集里（标成 y=1），R@20 刷到 0.992。必须保证 truth 完全不进训练。
9. **R@10 恒等于 0.500 不是 bug**：正例只有 20 条，top10 最多装 10 条，R@10 上限就是 0.5。R@50=1.0 同理（候选池只有 179 条）。
10. **char ngram 的 minDf 陷阱**：为了「特征可读」设 minDf=3，直接把 R@20 从 0.70 砍到 0.15。
11. **负例池污染特征**：173 条负例共享引流话术，`topFeatures` 权重最大的全是 `"ar"` `"都没"` `" 为什么"` 这类句式指纹，不是内容特征。必须按 batch 留出评估（§5.9）。
12. **评估池必须固定**：第一版按 batch 留出时让评估池只含被留出的那批（20 条），比模式 A（198 条）小得多，质心模式 B 0.381 反而高于模式 A 0.050——两个模式不可比。固定池子后质心两模式都是 0.050（它不用负例训练，本该相同）。
13. **peft 0.20 撞 torchao 版本冲突**：环境是 torchao 0.14.1，peft 要求 >=0.16，导入即报 ImportError。手写 `LoRALinear` 绕过。
14. **LoRA 参数设备**：手写 LoRA 时 `nn.Parameter` 默认建在 CPU，forward 报 `mat2 is on cpu`，必须显式指定 `device=base.weight.device`。
