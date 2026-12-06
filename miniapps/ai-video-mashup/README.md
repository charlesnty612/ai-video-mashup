# 二创混剪（ai-video-mashup）

本机 Mini App：Web 前端 + Node 服务。扫描本地素材文件夹，按编排 JSON 批量生成 9:16 竖屏混剪成片。

## 使用

1. 把素材按语义放入若干子文件夹（如 intro / body / outro），每个子文件夹是一个轨道组，组内按文件名自然序排列。
2. 在页面填入素材根目录，并填写编排 JSON（可点“填入示例编排”）。
3. 点“生成成片”。任务进度与成片列表在页面展示；点击任务行的“成片”查看结果，“中断”/“续跑”管理长任务。

## 编排 JSON

字段示例（可直接复制到编排框，按素材调整）：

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

- `pairing`: `index`（第 i 条取每组第 i 个文件，成片数=各组最小值）或 `explicit`（用 `sequences` 显式列出每条片段序列）。
- `transition`: `cut` 硬切，或 `xfade` 转场（`durationSec` 必须短于最短片段；渲染前按真实片段时长硬校验，超限编排会被拒绝）。

## 任务结果表述

逐条成片分别记录成功/失败（ok/error）。任务顶层状态区分：全部成功、部分成功（含失败条数）、全部失败；单条失败不影响其它成片。

## 数据与依赖

任务状态、中间产物与成片均写在宿主注入的数据目录下，重启后可恢复，非终态任务标记为已中断、可续跑。
ffmpeg/ffprobe 为硬依赖：优先 `AVM_FFMPEG` / `AVM_FFPROBE` 环境变量，其次包内 `miniapp/node/vendor/ffmpeg/`，再次系统 PATH；缺失时页面显示可见提示并禁用生成按钮，不静默失败。第三方许可见随包的 NOTICE。

## AI 纠偏（能力边界）

AI 只看文件名和数量，看不到画面内容；只把编排修成合法且引用真实素材的形式，并逐条说明改动。点“AI 检查编排”触发，最多一次调用，不自动执行；返回后需自行点“生成成片”。模型不可用时明确降级提示，原编排不改。

## 许可

自研代码 MIT License（见随包 LICENSE）；第三方依赖义务见 NOTICE。
