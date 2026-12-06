# ai-video-mashup（MVP）

原生 Mini App：Web 前端 + 本机 Node 服务。扫描本地素材文件夹，按编排 JSON 批量生成 9:16 竖屏混剪成片。

## 目录结构
- `miniapp/miniapp.json` — 清单（surface `/mashup`，lifecycle `on-demand`，含 `permissions.agent:["run"]` 与 `engines.mcode:">=3.1.20"`）
- `miniapp/client/` — 静态页面（仅同源 fetch，不使用 `window.miniapp`）
- `miniapp/node/` — HTTP 服务、任务状态机、编排校验/扫描/配对、ffmpeg 渲染、LLM 编排纠偏
- `miniapp/node/vendor/ffmpeg/` — 第三方运行时依赖预留目录（当前未放二进制）
- `tests/` — node:test 测试（M0–M4 + capabilities + LLM 纠偏 6 例）
- `tools/` — plan-preview 预览、benchmark 脚本（含真实素材 benchmark）
- `fixtures/` — 合成测试素材（无真实用户数据）

## 使用
1. 把素材按语义放入若干子文件夹（如 intro / body / outro），每个子文件夹是一个轨道组，组内按文件名自然序排列。
2. 在页面填入素材根目录，并填写编排 JSON（可点“填入示例编排”）。
3. 点“生成成片”。任务进度与成片列表在页面展示；点击任务行的“成片”查看结果，“中断”/“续跑”管理长任务。

编排 JSON 首版字段见 `fixtures/plan.sample.json`。配对方式：
- `index`（默认）：第 i 条成片取每组第 i 个文件；成片数 = 各组文件数最小值。
- `explicit`：在编排 JSON 里用 `sequences` 显式列出每条成片的片段序列。

## 数据落盘（具体文件）
所有状态写在 Host 注入的 `dataDir` 下，原子写（临时文件 + rename）：

- `dataDir/jobs/<jobId>.json` — 单个任务的完整状态：`state/progress/message/root/plan/scan/pairs/outputs[]`，每条 output 记录 `index/clips/file/durationSec/ok/error`。
- `dataDir/jobs/<jobId>/work/` — 渲染中间产物：`p<i>-n<k>.mp4`（每条片段统一规格后的文件）、`p<i>.srt`（启用字幕时生成的文本轨）。续跑时复用已成功的成片，不重写。
- `dataDir/jobs/<jobId>/outputs/out-<index>.mp4` — 最终成片；页面“下载”链接由 `GET /api/jobs/:id/outputs/:index` 仅从该目录按任务记录的文件名提供，不接受任意路径。
- `dataDir/jobs/.<jobId>.<pid>.tmp` — 原子写临时文件，rename 后消失。

宿主回收后重启，`start(context)` 读取 `dataDir/jobs/*.json` 恢复任务列表；非终态任务标为 `interrupted`，可续跑。

## 任务状态与恢复
状态：`queued | scanning | planning | rendering | done | failed | interrupted`。页面重开可恢复任务列表；长任务被中断后续跑或明确标记 interrupted；单条成片失败不影响其它成片，逐条记录 ok/error。

## 渲染
- Node spawn ffmpeg CLI（重活在子进程），统一到目标分辨率/帧率（scale+crop 裁剪填充，不拉伸），无音轨补静音轨。
- 硬切用 concat；转场用 xfade + acrossfade，转场时长不得长于最短片段（钳制逻辑有单元测试 + 端到端双层看守，并做过突变验证）。
- 字幕为可选 mov_text 文本轨（不烧录），BGM 用 amix 混流，逐流音画时长相等（有 ffprobe 逐流断言看守）。
- ffmpeg/ffprobe 为硬依赖：优先 `AVM_FFMPEG` / `AVM_FFPROBE`，其次 `miniapp/node/vendor/ffmpeg/`，再次系统 PATH。启动时探测一次，缺失时页面显示可见提示并禁用“生成成片”，不静默失败。详见 `NOTICE`。

## 实测性能（机器相关 + 素材规格，勿外推）

| 场景 | 素材 | 墙钟 | CPU 时间 | 平均并行 | 输出 |
|---|---|---|---|---|---|
| 合成素材（`tools/benchmark.mjs` 自带复跑） | 3×320×180/1.2s 合成片段 → 1080×1920@30 | 0.82s | 5.50s | 6.70 核 | 1080×1920@30 / 2.8s |
| 真实素材（`tools/benchmark-real.mjs`） | 1×1080×1920@30 / 110.016s 真实录播 MP4（含音轨） | 20.523s（normalize 10.402 + final 10.121） | 249.703s（132.906 + 116.797） | 12.17 核 | 1080×1920@30 / 110.016s |

说明：Bunny 独立复跑合成素材得 0.83s / 5.00s / 6.0 核，与本机自测 0.82s / 5.50s / 6.70 核的差异来自机器负载与采样窗口；均为 libx264 软件编码、veryfast/crf28。数字仅适用于上述素材规格与本机，不代表其它机器/素材。

## AI 纠偏（第二版）
- 能力边界：**AI 只看文件名和数量，看不到画面内容**。它只把用户的编排 JSON 修成能通过规则校验、且引用真实存在素材的合法编排，并逐条说明改了什么；「哪段适合当开场、哪段是废话」仍由人判断。
- 触发：表单旁的「AI 检查编排」按钮；规则校验失败后错误区旁的「让 AI 修一下」按钮。每次点击最多一次 agent 调用，不自动调用、不批量、不轮询。
- 接口：`POST /api/plan/assist`，请求 `{ root, planRaw }`；成功返回 `{ ok:true, plan, changes, warnings }`，失败返回 `{ ok:false, reason, errors, warnings }`（`unavailable` / `no_agent` 用 HTTP 503，其余 200）。
- 不自动执行：LLM 返回的 plan 只写回编排文本框并列出逐条改动；用户仍需自己点「生成成片」。
- 二次校验硬闸门：LLM 输出必须再过 `validatePlan` 与素材引用存在性检查；不合法或引用不存在素材一律 `invalid_output`，丢弃、不写回、不落库、不进渲染。
- 降级行为（禁止静默）：模型不可用 / 权限未开 / 无 `context.agent` → `no_agent` 或 `unavailable`；60 秒超时 → `timeout`；解析失败重试 2 次仍失败 → `parse_failed`。失败时页面显示「AI 纠偏未完成：<原因>」，并说明规则校验结果照常显示、原编排未改。
- 隐私：发给 LLM 的只有组名、文件名与数量；不发绝对路径、用户名或凭据。
- 清单已声明 `permissions.agent:["run"]`，并按 SDK 契约补 `engines.mcode:">=3.1.20"`。宿主内真实 `context.agent.run` 尚未验证（需授权发布到宿主）。

## 测试
```bash
npm test
```
当前 32 项测试通过（M0 1 / M1 3 / M2 边界 5 + 渲染 1 / M3 2 / M4 4 / capabilities 2 / LLM 纠偏 7 / 转场闸门 4 / 任务状态表述 3）。
