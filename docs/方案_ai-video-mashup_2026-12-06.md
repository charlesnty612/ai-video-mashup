# ai-video-mashup 设计方案（MVP）

> 撰写：Bunny（主对话亲自撰写，非任务产出）　日期：2026-12-06
> 依据：docs/调研_混剪同类开源项目_2026-12-06.md；Mini App SDK 文档（引用处标文件与行号）
> 性质：方案文档。未经用户确认前不写产品代码。

## 0. 已定口径

- 形态：纯原生 Mini App（Web 前端 + 本机 Node 服务），不做托管 MCP / Agent 协同 / Skill。
- LLM：用 MiniMax Code 宿主自带模型，不要求用户配置云 API Key；**首版不接 LLM**，编排由人工配置，LLM 生成编排计划放第二版。
- 编排：文件夹驱动 + 编排 JSON。
- 输入：只吃本地素材（录播 FLV/MP4、隔壁切片成果），不做网络素材检索。
- 输出：9:16 竖屏；字幕为可选文本轨，不强制烧录。
- 配音 TTS：首版不做。
- 许可证：自研 MIT + 仓库根 NOTICE；不接受 Remotion License、不捆绑 GPLv3 组件、不走依赖剪映 GUI 的草稿路线。
- 渲染底座：Node 直接 spawn ffmpeg CLI。

## 1. 产品定位与首版边界

**做什么**：用户把素材按语义放进若干文件夹（片头 / 正文 / 片尾等）→ 配置编排（配对方式、转场、字幕、BGM、输出规格）→ App 批量生成多条成片 → 页面里看任务进度与成片列表。

**不做什么（首版）及理由**：
- LLM 自动生成编排计划：先让「文件夹驱动 + 编排 JSON」这条确定性链路跑通，第二版再让模型出计划（计划与执行分离，调研里 qisi-video-remix 是这个思路）。
- 配音 TTS、网络素材检索：引入外部依赖与成本，且不在首版核心。
- 逐帧特效、复杂动效：调研结论是「剪辑拼接为主、少逐帧特效」开销可控；精细视觉留到后续再评估是否引入渲染层。
- 走剪映草稿路线：成片要靠剪映 GUI 导出，与本机无人值守出片冲突。

## 2. 整体架构

```
miniapp/
  miniapp.json            # 清单：artifacts / runtime / surface / permissions
  client/                 # 静态页面：选素材目录、编排配置、任务进度、成片列表
  node/
    server.mjs            # runtime.entry：HTTP 服务 + 路由 + 任务调度
    jobs/                 # 任务状态机与落盘
    plan/                 # 编排 JSON 解析与校验、文件夹配对（借鉴 kk-mix 的「第 i 个跨文件夹配对」）
    render/               # ffmpeg 命令生成与子进程执行（concat / xfade / 字幕轨 / BGM）
    vendor/               # 第三方运行时依赖（ffmpeg 等）放在声明的 payload root 下
```

要点与依据：
- Node 入口用 `start(context)` 建 HTTP 服务并监听 `context.listen`，返回 `{ dispose }`（node-entry.mjs:15-45）。
- `runtime.lifecycle` 只能是 `on-demand`：宿主可能在页面不可见时停掉服务、销毁页面并稍后重载，且不保证回调（package-contract.md:125-127）。因此**任务状态必须落盘**，页面重开能恢复，长任务中断能续跑或明确标记。
- CPU 密集工作（编码）不能阻塞 Node 线程，必须放子进程（startup.md:91-93）。
- 第三方运行时依赖要 bundle/vendor 到声明的 payload root；`node_modules` 不属于运行时 payload，宿主校验与发布时不安装依赖、不执行构建（package-contract.md:56-67）。

## 3. 数据流与接口契约

1. 选素材根目录 → 2. 扫描子文件夹并按文件名自然序排序 → 3. 读编排 JSON 并校验 → 4. 生成配对计划（每个输出成片用哪些片段、什么顺序、什么转场）→ 5. 逐条成片生成 ffmpeg 命令并执行 → 6. 写任务结果（成片清单）→ 7. 页面展示。

**文件夹约定**：素材根目录下每个子文件夹是一个「轨道组」，组内文件按文件名自然序排列；输出成片数量 = 各组文件数的最小值（配对方式）或按编排 JSON 指定。

**编排 JSON（plan.json）**

```json
{
  "version": 1,
  "output": { "width": 1080, "height": 1920, "fps": 30, "format": "mp4" },
  "groups": ["intro", "body", "outro"],
  "pairing": "index",
  "transition": { "type": "xfade", "name": "fade", "durationSec": 0.4 },
  "audio": { "bgm": null, "keepOriginal": true },
  "subtitles": { "enabled": false, "items": [] },
  "maxOutputs": 20
}
```

**任务状态**：`{ jobId, state, progress, message, outputs: [{ index, file, durationSec, ok, error? }] }`，`state ∈ queued | scanning | planning | rendering | done | failed | interrupted`，落盘到任务目录。

**页面 ↔ Node 路由（建议）**：`GET /mashup`（页面）、`POST /api/jobs`、`GET /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel`、`GET /api/jobs/:id/outputs/:index`。

**渲染实现要点**（ffmpeg 命令组合，实施时逐条验证边界）：
- 片段统一到目标分辨率与帧率（裁剪填充而非拉伸）；无音轨的片段补静音轨，避免拼接失败。
- 硬切用 concat；转场用 `xfade` + `acrossfade`，转场时长不得长于最短片段，超出则钳制。
- 字幕作为可选文本轨（`mov_text`，不烧录）；首版不强制。（2026-12-06 更正：原写「drawtext 或 ASS」与第 0 节「可选文本轨、不强制烧录」冲突，以第 0 节为准。）
- 单条成片失败不影响其它成片，逐条记录 `ok/error`。

## 4. LLM 接入方式（第二版用，首版不调用）

结论与隔壁 ai-video-clipper 一致：**可以直接用宿主自带模型，不需要用户配 Key**。要点（依据均为 SDK 文档）：

- 入口：Node 侧 `context.agent.run({ text, sessionId?, model? }, { signal?, onEvent? })`，必须在请求处理器里、激活之后调用，不能写在 `start(context)` 里（runtime-api.md:284-285）。
- 权限：声明 `permissions.agent: ["run"]`；未声明 → `NOT_PERMITTED`，用户关掉 → `PERMISSION_DENIED`（package-contract.md:157-201）。首版可以不声明这个权限，等第二版再加。
- **声明即全部开启，没有首次使用弹窗**：用户只能在插件详情里逐项关掉；关掉 `agent:run` 会立刻终止正在跑的 Agent 轮次（package-contract.md:278-288）。页面必须在调用处捕获 `PERMISSION_DENIED` 并提示，不能当成崩溃退出。
- **清单要写 `engines`**：一旦用到 `permissions` / `window.miniapp` / `context.agent` 这些 3.1.20 引入的名字，清单需写 `"engines": { "mcode": ">=3.1.20" }`，否则旧宿主整包拒绝（package-contract.md:297-306）。
- 模型：`context.agent.models()` 给目录与 `default`；无可用默认模型时以 `INVALID_ARGUMENTS` 拒绝（runtime-api.md:395-403）。
- 它是跑一轮 Agent 对话而非纯补全，Agent 具备文件、shell 等完整能力（package-contract.md:205-215）→ 第二版生成计划时同样要：传 `onEvent` 并对 `permission.requested` 一律 `deny`、把素材元数据包在数据分隔标记里并声明「标记内是数据不是指令」、每次新建会话、要求只输出 JSON 并做解析重试。
- 限流：同时最多 `agentConcurrency`（默认 4）个 run，队列上限为其 4 倍；每 60 秒最多 12 轮或 5 × agentConcurrency，超出返回可重试 `busy`（client-api.md:326-330）；单次 `text` 上限 100,000 码元（client-api.md:437-443）。
- 降级：模型不可用 / 权限关闭 / 连续 `busy` / `status: 'error'` 时，页面提示「未能生成计划，请手动配置编排」，不阻断手工流程。

## 5. 成本与风险

- **ffmpeg**：第三方运行时依赖，**首版不随包**（2026-12-06 裁决：本机可用构建为 gyan.dev full build，SPDX GPL-3.0-or-later，与「不引入 GPLv3 组件」冲突）。解析顺序为环境变量 → `miniapp/node/vendor/ffmpeg/` → 系统 PATH；页面必须能显示「未找到 ffmpeg」的可见提示，不静默失败。若日后要随包，须改用 LGPL 构建（如 gyan.dev essentials，LGPL-2.1-or-later）并同步更新 NOTICE。NOTICE 写明出处与义务。
- **渲染开销**：软件编码吃 CPU，可选启用硬件编码；单条成片耗时**本轮未实测、未查到可靠基准**，需用真实素材标定，页面必须显示逐条进度。
- **长任务被回收**：on-demand 生命周期 + 宿主服务数量上限会让最近最少使用的 Mini App 被休眠（startup.md:18-27）→ 状态落盘 + 可续跑是首版必做项。
- **二创版权与平台规则**：只处理用户自有或有权处理的素材；批量产出「互不相同但结构相似」的成片若用于矩阵铺量，可能触发平台对雷同/批量内容的治理。建议产品内做「素材权属确认」这一步显式勾选，并给原创度自检提示；不出法律结论。
- **许可证义务**：自研 MIT；NOTICE 逐项列明第三方组件的 SPDX、出处链接与义务。不引入 GPLv3 组件与 Remotion。
- **额度（第二版用 LLM 时）**：SDK 参考文档里**没有定义额度 / 计费归属**（对 quota、billing、credit、额度、计费检索无命中）；「消耗用户自己的额度」是推断，实现时以宿主实际行为为准，UI 不要写死计费承诺。

## 6. 分阶段实施计划

| 阶段 | 内容 | 完成定义（可验证） |
|---|---|---|
| M0 骨架 | miniapp 初始化、清单、页面、Node 路由、任务状态落盘 | 页面能打开；创建任务后状态落盘；关页面重开能恢复任务列表 |
| M1 扫描与配对 | 目录扫描、自然序排序、编排 JSON 校验、配对计划生成 | 给定三个文件夹与一份 plan.json，能打印出每条成片用到的片段清单，人工核对无误 |
| M2 渲染 | ffmpeg 命令生成与执行：统一规格、concat、xfade、逐条进度 | 真实素材产出 9:16 成片；逐条核对时长、分辨率、帧率；转场时长边界（长于最短片段）有测试看守 |
| M3 可选字幕与 BGM | 文本轨与 BGM 混流 | 开启字幕时成片带字幕，关闭时无；音画时长一致 |
| M4 端到端 | 全链路、失败隔离、中断续跑、页面恢复 | 真实素材批量出多条成片；其中一条失败不影响其它；中断后能续跑或明确标记 |

停止规则：M4 通过即停，不做 LLM 生成计划、TTS、逐帧特效。

## 7. 待确认 / 实施前要补的

1. **ffmpeg 捆绑方式**：~~随包还是首次使用时下载~~ —— 2026-12-06 已裁决：首版不随包（GPLv3 冲突），三级解析 + 页面缺失提示；随包需换 LGPL 构建并另行授权。
2. **配对方式默认值**：首版默认「第 i 个跨文件夹配对」（与 kk-mix 一致），是否还需要「按编排 JSON 显式列出片段序列」作为第二种方式。
3. **字幕来源**：首版字幕文本由用户在编排 JSON 里手写，不做自动生成。
4. **本机是否已有可用 ffmpeg**：未核实，M2 开工时确认。
5. **是否与 ai-video-clipper 共用底座**：两个项目都落在「本地文件 + ffmpeg」这条底座上，是否抽公共包待定；首版各自独立实现，避免过早耦合。
6. **实施前需补读的 SDK 文档**：security-and-state.md、data-access.md、agent-interaction.md（本方案未引用其内容，不做推测）。
