# 方案：ai-video-mashup 第二版 · LLM 编排纠偏

日期：2026-12-06　作者：Bunny（主对话亲自撰写，未派任务代写）
适用工作区：工作区根目录（本仓库）
前置：MVP 首版（方案 docs/方案_ai-video-mashup_2026-12-06.md 的 M0–M4）已施工完成并经 Bunny 核对通过。

## 0. 一句话口径

LLM 只做「编排纠偏」：把用户的编排 JSON 修成能通过规则校验、且引用真实存在的素材的合法编排，并逐条说明改了什么。它不选内容、不改文件、不自动执行；规则校验仍是最终闸门，LLM 不能绕过。

## 1. 为什么做、解决什么问题

首版是「文件夹驱动 + 人工编排 JSON」。人工写 JSON 的典型错误是结构性的：字段名写错、`groups` 与实际子文件夹不一致、`explicit` 序列引用了不存在的文件、各组文件数差很多导致只出很少成片、转场时长比最短片段还长。这些错误首版只能报错，用户得自己改 JSON。LLM 擅长把「报错信息 + 素材清单」翻译成一份改好的 JSON，这正是它的强项，也是用户说的「能纠偏」。

## 2. 能力边界（必须写进页面文案，不许夸大）

- LLM 只看元数据：组名、每组文件名与数量、（可选）每个文件的时长与分辨率。它**看不到画面内容**。
- 能修：字段与类型错误、非法组名/文件名、组名与实际目录对不上、`explicit` 序列引用不存在的素材、各组数量悬殊导致成片过少、转场时长与最短片段冲突、`maxOutputs` 与实际可配对数不符。
- 不能修：哪段素材适合当开场、哪段是废话、素材内容好不好。这些仍由人判断。
- 页面提示文案必须包含一句「AI 只看文件名和数量，看不到画面内容」。

## 3. 交互与接口

### 3.1 触发（不做自动调用，省额度）
- 规则校验失败时，错误区旁出现「让 AI 修一下」按钮。
- 表单旁常驻「AI 检查编排」按钮，用户主动点。
- 每次点击最多一次 agent 调用；不批量、不后台轮询。

### 3.2 生效（不自动执行）
- LLM 返回的 plan 写回编排文本框，并列出逐条改动（原文 → 改后 + 理由）。
- 用户仍需自己点「生成成片」。系统不替用户提交任务。

### 3.3 接口
`POST /api/plan/assist`，请求 `{ root, planRaw }`：
- 成功：`{ ok: true, plan, changes: [{ path, from, to, reason }], warnings: [] }`
- 失败：`{ ok: false, reason: 'invalid_output' | 'unavailable' | 'timeout' | 'parse_failed' | 'no_agent', errors: [...] }`，HTTP 503 用于 `unavailable` / `no_agent`，其余 200 带 `ok:false`。
- 服务端流程固定为：`validatePlan(planRaw)` → `scanMaterial(root, groups)` → 组装提示词 → 一次 agent 调用 → 解析 JSON（失败重试最多 2 次）→ **对 LLM 输出再跑一次 `validatePlan` 与引用素材存在性检查** → 通过才返回 `ok:true`。
- **二次校验是硬闸门**：LLM 输出不合法或引用了不存在的素材，一律丢弃并返回 `invalid_output`，绝不落库、绝不进入渲染。

### 3.4 清单与权限
- `miniapp/miniapp.json` 增加 `permissions.agent: ["run"]`（当前清单无 `permissions` 键）。
- Node 侧通过 `context.agent` 调用；沿用 ai-video-clipper 已核实的口径：`models()` 列宿主模型目录、`run({ text, model })` 跑一轮返回文本；传 `onEvent` 并对 `permission.requested` 一律 deny；每次调用新建会话；提示词要求只回 JSON。

## 4. 降级与错误处理（禁止静默）

- 模型不可用 / 权限未开 / 无 `context.agent` → `no_agent` 或 `unavailable`，页面显示「AI 纠偏不可用：<原因>，规则校验结果照常显示」，原流程不受影响。
- 解析失败重试 2 次后仍失败 → `parse_failed`，页面显示原因，不得当作成功。
- 超时 60 秒 → `timeout`。
- 任何降级都必须带 `warnings` 或 `reason`，**不允许出现「没反应也没提示」的情况**（这是 ai-video-clipper 第一轮踩过的坑）。

## 5. 不做什么

- 不让 LLM 挑选素材内容、不做语义判断、不生成字幕文本内容。
- 不做 TTS、不做网络素材检索、不做逐帧特效。
- 不自动提交渲染任务；不改 `render/` 下任何渲染逻辑；不改首版 M0–M4 的行为与既有断言。
- 不推送、不发布、不初始化 git；不动 Live Stream Recorder / biliup / ai-video-clipper。

## 6. 测试看守与突变验证

新增 `tests/llm-plan.test.mjs`（用内存 mock agent，不依赖宿主）：
1. 非法 plan + mock 返回合法 plan → `ok:true`，`changes` 非空。
2. mock 返回仍非法的 plan → `ok:false`、`reason:'invalid_output'`、不返回 `plan`。
3. mock 返回引用不存在素材的 `explicit` 序列 → 同上丢弃。
4. mock 抛错 / 超时 / 返回非 JSON → 分别得到 `unavailable` / `timeout` / `parse_failed`，且 `warnings` 或 `reason` 非空。
5. 无 `context.agent` → HTTP 503 且 `reason:'no_agent'`。
6. 页面与脚本包含能力边界文案（「看不到画面内容」）与失败提示文案。

突变验证（必须做，且先存盘当前实现再改缺陷版）：
- 去掉「对 LLM 输出再校验」这一步 → 用例 2、3 必须变红。
- 把 `parse_failed` 当成功返回 → 用例 4 必须变红。
- 去掉 `no_agent` 分支 → 用例 5 必须变红。
恢复后全量 `npm test` 必须回到全绿，并报告总测试数。

## 7. 开工门

- 做什么：第 3–6 节。
- 不做什么：第 5 节（理由：超出「纠偏」定位，且会动到已验收的渲染链路）。
- 完成定义（DoD）：第 6 节六条用例全绿、三项突变验证变红后恢复、全量 `npm test` 全绿、`README.md` 增补「AI 纠偏」一节（含能力边界与降级行为）、清单权限声明已加。
- 停止规则：宿主内真实 agent 调用无法验证时，如实报「未验证」，不反复尝试发布到宿主（需用户授权）。

## 8. 未验证与风险（必须如实写进报告）

- **宿主内真实 `context.agent.run` 尚未验证**：ai-video-clipper 第一轮也只有内存 mock。要真机验证必须发布到宿主，需用户授权。
- 额度：每次点击消耗宿主额度；因此不做自动调用。
- 隐私：发给 LLM 的只有组名、文件名与数量；不得发送绝对路径、用户名或任何凭据。真实素材路径不进代码与文档。
