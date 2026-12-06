# 第三方运行时依赖目录（payload root）

本目录用于放置随包分发的第三方运行时依赖（当前为空）。

## ffmpeg / ffprobe
- 项目硬依赖；运行时按以下顺序解析：
  1. 环境变量 `AVM_FFMPEG` / `AVM_FFPROBE`
  2. 本目录 `miniapp/node/vendor/ffmpeg/ffmpeg(.exe)` 与 `ffprobe(.exe)`
  3. 系统 PATH
- **当前未放置任何二进制**：本机可用构建为 gyan.dev full build，`ffmpeg -L` 显示 GPL-3.0-or-later，放入 payload 会违反「不引入 GPLv3 组件」约束。
- 若需随包分发，请改用 LGPL 构建（如 gyan.dev essentials，LGPL-2.1-or-later），放到本目录，并同步更新仓库根 `NOTICE` 的 SPDX 与义务说明。
