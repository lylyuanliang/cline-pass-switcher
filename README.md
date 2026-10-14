# Cline Pass 上游控制台（cline-pass-switcher）

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A5%2018-green)
![Docker](https://img.shields.io/badge/docker-ready-2496ED)

**零依赖**的 Node.js 本地/服务器代理 + 网页控制台，用于 [Cline Pass](https://cline.bot/cline-pass) 订阅：

- 🔍 **上游枚举与校验** —— 列出订阅模型背后每一条上游渠道（含响应元数据里的 `fallbacksAvailable`），并一键实测哪些「✔可用 / ⏳限流 / ✘不可钉」
- 🎯 **上游钉住** —— 严格钉住 / 优先+回退两种模式，支持按最低成本、最快首字、最高吞吐排序。**注意**：2026-10 起 Cline 网关只在直连（OpenRouter）管道上遵守上游偏好，规划器（Vercel）管道已忽略（见下文「实测记录 2026-10」）
- 🔁 **上游模型覆盖（2026-10 新增）** —— 订阅模型被网关改绑到私有单渠道（`private/*-contributor`）后没有可选上游，可为该模型指定一个网关目录模型（如 `deepseek/deepseek-v4.1-flash`），代理会把发往网关的 `model` 换成它——这是目前唯一还能改变实际路由的开关
- 🧬 **多上游优先级故障转移（2026-09-06 新增）** —— 勾选多个上游即按勾选顺序逐个尝试：第一个异常（报错 / 网络失败 / 超时）自动顺切下一个，全部失败才透传错误；每次尝试有独立 120s 超时与逐次尝试明细（请求头 X-Cline-Target-Upstream: a>b 与 X-Cline-Attempts，历史与测试台展示逐次尝试路径 upstream(502) 到 upstream(200)）
- 🚫 **上游排除** —— 勾「排除」的渠道永不被使用：勾选模式下从候选中剔除；自动模式与优先+回退模式下把排除换算成 only 白名单（已知上游 - 排除项）注入，两类管道均实测生效；网关侧渠道清单更新导致白名单过期时，报错中附带的最新渠道清单会被自动学习合并
- 👥 **账号池** —— 多账号管理、手动切换、轮询均衡、逐账号连通性测试与用量统计
- 📊 **观测** —— 每条请求自动记录实际命中的渠道、背后模型、耗时（含流式）
- 🔑 **代理密钥** —— 给下游客户端发一把独立密钥，可随时在页面轮换
- 🌐 **OpenAI 兼容** —— 任何 OpenAI 客户端 / Cline 扩展把 Base URL 指向代理即可，无侵入

![控制台截图](docs/screenshot-top.png)

---

## 30 秒上手（本地）

```bash
git clone https://github.com/<你的用户名>/cline-pass-switcher.git
cd cline-pass-switcher
node server.js        # 仅需 Node ≥ 18，无需 npm install
```

打开 <http://127.0.0.1:3123/>，在「账号管理」里添加你的 Cline Pass 账号（`sk_` 开头的 key）并保存即可。
没有 key 也能启动：页面会提示配置入口。

> Cline Pass key 从哪里来？购买 Cline Pass 订阅后，在 Cline 的账户设置里创建 API Key。
> 订阅模型 ID 均为 `cline-pass/*` 前缀（如 `cline-pass/glm-5.2`）。

客户端接入（任何 OpenAI 兼容工具）：

```
Base URL: http://127.0.0.1:3123/v1
API Key:  （在控制台「访问与安全」里设置代理密钥；本地留空 = 不鉴权）
Model:    cline-pass/glm-5.2 等
```

---

## Docker 部署

### 方式 A：All-in-one（自带 Caddy 自动 HTTPS，推荐新手）

```bash
mkdir -p data && cp config.example.json data/config.json
# 编辑 data/config.json，或在启动时用环境变量注入 key

# 有域名（A 记录指向服务器，自动签发 Let's Encrypt 受信证书）：
CPASS_DOMAIN=pass.example.com docker compose -f deploy/docker-compose.all-in-one.yml up -d --build

# 只有 IP（自签证书，浏览器需手动信任一次）：
docker compose -f deploy/docker-compose.all-in-one.yml up -d --build
```

访问 `https://你的域名/`（或 `https://服务器IP/`），控制台里设置代理密钥即可对外提供服务。

### 方式 B：已有一个性化反代（nginx 门户等）

根目录的 `docker-compose.yml` 只启动应用并绑定 `127.0.0.1:3123`，由你现有的 nginx/Caddy 做 TLS：

```nginx
location / {
    proxy_pass http://127.0.0.1:3123;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_buffering off;            # 流式响应必须
    proxy_read_timeout 600s;
}
```

### 环境变量

| 变量 | 说明 |
|---|---|
| `CLINE_PASS_KEY` | 上游 Cline Pass API Key（无 config 时自动创建账号） |
| `PROXY_KEY` | 下游代理密钥（客户端访问代理的凭据） |
| `PUBLIC_BASE_URL` | 门户展示的公网代理地址，如 `https://pass.example.com` |
| `PORT` / `BIND_HOST` / `DATA_DIR` | 端口 / 绑定地址（容器内为 0.0.0.0）/ 配置目录 |

环境变量在启动时覆盖 `config.json`；此后通过控制台保存设置，会以当前生效值写回文件。

---

## 配置参考（config.json）

| 字段 | 说明 |
|---|---|
| `accounts` | 账号池：`[{ name, key, enabled }]` |
| `accountMode` | `single` 手动指定 / `roundrobin` 轮询 |
| `activeAccount` | 单账号模式下使用的下标 |
| `proxyKey` | 下游代理密钥；空 = 不鉴权 |
| `publicBaseUrl` | 公网代理地址（控制台展示用） |
| `exposeCatalog` | `true` 时代理的 `/v1/models` 会合并 Cline 公开目录模型；默认 `false` 只返回订阅模型（避免客户端模型列表被淹没） |
| `knownModels` | 订阅模型清单（控制台主表） |
| `perModel` | 每模型的钉住配置：`{ upstream, upstreams, exclude, pinMode: strict\|preferred, sort: cost\|ttft\|tps, upstreamModel }` |
| `perModel[模型].upstreamModel` | 上游模型覆盖：发往网关时把 `model` 换成这个网关目录模型 id（如 `deepseek/deepseek-v4.1-flash`）；空 / 缺失 = 不覆盖。控制台「背后模型」列可直接编辑 |
| `apiKey` | 旧版单 key 字段，启动时自动迁移进 `accounts` |

---

## 核心机制：Cline Pass 的两条路由管道（实测发现）

Cline Pass 订阅模型在 Cline 网关之后分成两条管道，钉住上游的写法**完全不同**：

| 管道 | 实际后端 | 识别特征 | 钉住方式 |
|---|---|---|---|
| **直连**（direct） | OpenRouter | 响应顶层带 `provider` 与真实 `model` 字段 | 顶层 `provider.only / order` |
| **规划器**（planner） | **Vercel AI Gateway** | 响应带 `provider_metadata.gateway.routing` | **`providerOptions.gateway.only / order / sort`** |

**关键发现**：规划器管道的请求由 Vercel AI Gateway 执行，请求体里的顶层 `provider.only/order` 会被 Cline 丢弃
（这也是官方 API 上"换上游不生效"的原因），但 `providerOptions.gateway` 嵌套形式会**原样透传**：

```json
{
  "model": "cline-pass/glm-5.2",
  "messages": [],
  "providerOptions": { "gateway": { "only": ["alibaba"] } }
}
```

实测响应：`finalProvider: "alibaba"`，规划器理由变为 `Provider set restricted to: alibaba`。
参考：[Vercel AI Gateway — Provider Filtering, Ordering & Sorting](https://vercel.com/docs/ai-gateway/models-and-providers/provider-filtering-and-ordering)

### 上游枚举的三种手段

1. **响应元数据回读**：规划器管道带 `canonicalSlug` / `fallbacksAvailable` / `finalProvider`；直连管道顶层 `provider` 即实际上游；
2. **假上游探测**（零 token）：带不存在的 `only:["__probe__"]` 让网关在路由层报错并列出精确的可用渠道清单（两条管道的清单**不一致**，要分别取）；
3. **OpenRouter 公开接口** `GET /api/v1/models/{slug}/endpoints`：补充上下文长度/在线率（对直连管道有直接参考意义）。

### 实测记录（2026-09）

| 实验 | 结果 |
|---|---|
| glm-5.2 + 顶层 `provider.only/ignore/order` | 全部被网关丢弃，恒选同一渠道 |
| glm-5.2 + `providerOptions.gateway.only:["alibaba"]` | ✔ `finalProvider: alibaba` |
| glm-5.2 流式 + `only:["baseten"]` | ✔ 流式同样生效 |
| glm-5.2 + `providerOptions.gateway.sort:"cost"` | ✔ 按成本重排执行顺序 |
| glm-5.3-flash（直连）+ 顶层 `provider.only:["gmicloud"]` | ✔ `provider: "GMICloud"` |
| glm-5.3-flash + `providerOptions.gateway` | ✘ 无效（直连管道只认顶层 provider 形式） |

> 管道归属由 Cline 侧决定、可能随时间变化，控制台的「探测」会刷新每个模型的管道类型与渠道清单。

### 实测记录（2026-10-14，网关行为变化）

| 实验 | 结果 |
|---|---|
| `cline-pass/deepseek-v4.1-flash`（订阅模型） | 网关已改绑到 `private/deepseek-v4p1-flash-contributor`（`openai-compatible-private`），`fallbacksAvailable: []` —— **该模型已无备选上游** |
| 同一模型 + `gateway.only:["deepseek"]` | ✘ 仍落到私有渠道：钉上游无对象可钉 |
| 目录模型 `deepseek/deepseek-v4.1-flash` + `only` / `order` / `sort` / `models` / 顶层 `provider.*` | ✘ 全部 `finalProvider: alibaba`，响应带 `affinity:{outcome:"confirmed",pinnedProvider:"alibaba"}` —— **planner(Vercel) 管道已忽略上游偏好** |
| 同一模型直接请求（不钉） | ✔ 200，`canonicalSlug: deepseek/deepseek-v4.1-flash`，`fallbacksAvailable` 17 家（`deepseek`、baseten、fireworks…） |
| `cline-pass/glm-5.3-flash`（直连）+ 顶层 `provider.only:["gmicloud"]` | ✔ `provider: GMICloud` —— **direct(OpenRouter) 管道仍可钉** |
| 「假上游」探测 `only:["__probe__"]` | ✘ 不再报出渠道清单（200 或 500 `empty response content`），探测改为回读 `fallbacksAvailable` |

因此控制台自 2026-10-14 起：

1. 探测结果**只增不删**（拿不到清单时保留上一次结果，不再清成 0），并显示本次新增数；
2. `private/*` 开头的背后模型标记为「私有单渠道·网关已改绑」；
3. 新增 **上游模型覆盖**：为该订阅模型指定一个网关目录模型，发往网关的 `model` 换成它——改路由只能靠这个。

> 用上游模型覆盖时，渠道仍由网关决定（`affinity` 可能固定在某一家）；且走的是网关目录模型，计费口径可能与订阅额度不同，建议观察用量。

---

## 控制台功能一览

| 卡片 | 功能 |
|---|---|
| 账号管理 | 账号池增删改、显隐密钥、逐账号连通性测试、单账号/轮询模式、用量统计 |
| 访问与安全 | 修改下游代理密钥（即时生效）、公网代理地址、鉴权开关 |
| 订阅模型 | 背后模型（可就地编辑**上游模型覆盖**）/ 渠道数 / 最近实际渠道；渠道优先级与排除（支持手动添加上游）；严格钉住 / 优先+回退；排序 |
| 操作按钮 | 探测（刷新渠道清单，跟随上游模型覆盖）、测试（验证覆盖与目标上游是否被采纳）、校验（全渠道实测地图） |
| 测试台 | 任选模型+渠道发一条小请求，显示实际发送的模型、上游模型覆盖与响应回读的背后模型 |
| 请求历史 | 自动记录每条请求的账号、实际渠道、背后模型、上游模型覆盖、耗时、尝试序列（最近 100 条，含流式） |
| 完整目录 | Cline 公开目录模型，`:free` 变体可精确钉住 |

代理同时做了兼容性标准化：解包 Cline 的 `{"data":...}` 包装为标准 OpenAI 格式、错误统一为
`{"error":{"message":...}}`、附加 `X-Cline-Target-Upstream / X-Cline-Upstream-Model / X-Cline-Actual-Upstream / X-Cline-Canonical-Model / X-Cline-Account` 等响应头。

---

## 常见问题

**Q：为什么选了某个渠道会报 `invalid_request_error`？**
部分渠道被单独钉住时会因模型 ID 映射失败，还有渠道处于共享池限流（429）状态。点该模型行的「校验」，
把所有渠道实测一遍，下拉框会标注 ✔可用 / ⏳限流 / ✘不可钉。钉住失败的渠道会被自动学习标记。

**Q：限流的渠道还能用吗？**
能。限流是共享池的临时状态，过段时间重新「校验」即可；或改用「优先+回退」模式，限流时自动跳到其他渠道。

**Q：直接用官方 API 写 `provider.only` 为什么不生效？**
分两种情况：直连（OpenRouter）管道用顶层 `provider.only/order`；规划器（Vercel）管道的顶层 `provider.*` 会被 Cline 丢弃。
2026-10-14 起规划器管道**连 `providerOptions.gateway` 也一并忽略**（任何写法都落到同一家，响应里带 `affinity` 固定渠道），此时只能改用「上游模型覆盖」。

**Q：为什么某个模型探测出来的上游数是 0？**
三种情况：该模型被网关改绑到 `private/*-contributor` 私有单渠道（真的没有备选上游，控制台会标「私有单渠道·网关已改绑」）；
网关不再配合「假上游」探测报出清单；或探测请求本身失败。
自 2026-10-14 起探测结果只增不删，拿不到清单时会保留上一次结果并标注「本次探测未返回清单」，不会再清成 0。

**Q：怎么把某个订阅模型强制换到别的上游模型？**
在该行「背后模型」列填上游模型（网关目录里的模型 id，如 `deepseek/deepseek-v4.1-flash`）并点「应用」。
代理会把发往网关的 `model` 换成它，客户端仍然用 `cline-pass/*` 调用。点「探测」会探测这个上游模型（拿到它真正的渠道池），
点「测试」会用响应的 `canonicalSlug` 判定覆盖是否被网关采纳。清除 = 填回空值点「应用」。

**Q：两条管道的渠道清单为什么不一样？**
钉住发生在不同后端（OpenRouter vs Vercel AI Gateway），各自支持的渠道池不同，要以对应清单为准。

**Q：订阅额度怎么计？**
经代理的请求与直连官方 API 计费一致；「探测/测试/校验」会产生极小额的真实请求（每次约 0.0002 美元级）。
**例外**：使用「上游模型覆盖」时走的是网关目录模型，计费口径可能与订阅额度不同，注意观察用量。

---

## 安全提醒

- `config.json` / `data/` 含明文密钥，已在 `.gitignore` 排除，**不要提交或分享**；
- 对外部署务必设置 `proxyKey`（控制台可随时轮换）；
- 「重试博弈」`maxRetries > 0` 时会放大请求量，注意额度消耗。

## License

[MIT](LICENSE)
