# 上游模型覆盖 + 探测修复（2026-10-14）

## 背景：两个网关侧变化

活体实测（2026-10-14，`api.cline.bot`，账号 1）：

| 现象 | 证据 |
|---|---|
| 订阅模型被改绑到私有单渠道 | `cline-pass/deepseek-v4.1-flash` → `canonicalSlug=private/deepseek-v4p1-flash-contributor`，`finalProvider=openai-compatible-private`，`fallbacksAvailable=[]` |
| 「假上游」探测通道失效 | `providerOptions.gateway.only:['__probe__']` 与顶层 `provider.only:['__probe__']` 都不再报出 `Available providers are:`，改为 200 或 500 `empty response content` |
| planner 管道忽略上游偏好 | `deepseek/deepseek-v4.1-flash` 上 `only` / `order` / `sort` / `models` / 顶层 `provider.*` 全部落到 `finalProvider=alibaba`，响应带 `affinity:{outcome:confirmed,pinnedProvider:alibaba}` |
| direct 管道仍可钉 | `cline-pass/glm-5.3-flash` + 顶层 `provider.only:['gmicloud']` → `provider=GMICloud` |
| 上游模型可直连 | `deepseek/deepseek-v4.1-flash` 请求成功，`fallbacksAvailable` 17 家，`deepseek` 在列 |

结论：订阅模型侧已无「可选上游」可钉；唯一还能改变实际路由的开关是**请求里的 model 本身**。

## 设计

### 1. 配置字段

`perModel[模型].upstreamModel: string | null`

- 非空时：发往 Cline 网关的 `body.model` 替换为该值；代理对外暴露的模型名、`config.perModel` 的键、历史/观测口径都不变。
- 空 / 缺失 = 不覆盖。
- 校验：`^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*(:[a-z0-9-]+)?$`，长度 ≤ 120；非法值 `/api/config` 返回 400 并说明格式。
- 兼容：`/api/config` 保存时字段缺失（旧版页面）保留原值，显式 `""`/`null` 才清除，避免误清。

### 2. 请求链路

`handleChat`（`/v1/chat/completions` 等）与 `/api/test` 在调用 `runChatChain` 前替换 model；响应头新增
`X-Cline-Upstream-Model`（未覆盖时回落到模型名），请求历史新增 `upstreamModel` 字段。

### 3. 探测与校验跟随覆盖

`probeModel(target, storeKey)` 与 `validateUpstreams` 都用覆盖后的上游模型发请求、把结果记在订阅模型的配置键下，
并记录 `probeTarget`。理由：覆盖生效后，订阅模型的路由已经用不上，探测它得到的渠道清单没有参考价值。

### 4. 探测结果只增不删

`upstreams` 改为「本次新发现 ∪ 上一次已知」，并记录 `freshUpstreams`（本次新增数）。
拿不到清单时不再把旧列表清成 0——这正是「截图里有 15 个渠道、点一次探测变 0」的原因。
渠道来源同时改用响应元数据的 `fallbacksAvailable`（无需依赖已失效的 `__probe__` 报错通道）。

### 5. 私有单渠道标记

`canonicalSlug` 以 `private/` 开头时记 `privateChannel: true`，控制台显示「私有单渠道·网关已改绑」，
上游数显示「单渠道」，面板里说明钉上游不生效并引导用上游模型覆盖。

### 6. 控制台

- 「背后模型」列：显示 `canonicalSlug`、覆盖徽章、以及「上游模型」输入框 + 应用/清除。
- 上游面板：新增「手动添加上游」输入框（探测拿不到清单时的手工入口），手工 slug 会并入面板可选项。
- 测试台：显示「实际发送」的模型与「上游模型覆盖」，并用响应回读的 `canonicalSlug` 判定覆盖是否被网关采纳。
- 顶部横幅按新实测改写，不再宣称 planner 管道可精确钉住。

## 已知边界

- 覆盖只改变**请求哪个上游模型**，不保证命中某个渠道：planner 管道仍由网关（含 `affinity`）决定渠道。
- 走网关目录模型可能与订阅额度计费口径不同，需观察用量。

## 验证

- `test/upstream-model.test.mjs`（新增）：mock 上游 + 隔离 DATA_DIR，15 项断言，覆盖改发、透传、响应头、历史、
  配置校验/合并、探测只增不删、探测跟随覆盖、私有单渠道标记；零真实额度消耗。
- `test/stream-interrupt.test.mjs`（既有）：仍通过。
- 真机：`cline-pass/deepseek-v4.1-flash` + 覆盖 `deepseek/deepseek-v4.1-flash` → 响应头与历史均为该上游模型，
  流式响应的 `canonicalSlug` 一致；探测返回 17 个渠道（`deepseek` 在列）。
