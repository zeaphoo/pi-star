# 潜在问题记录

这里记录已识别、但尚未决定是否处理或如何处理的潜在问题。

## 1. 多 session 并发时无文件写操作是否还要生成 artifacts

- **状态**：待讨论
- **相关模块**：checkpoints / artifacts（`docs/agents/checkpoints.md`）
- **问题描述**：
  当同一个目录下有多个 session 同时进行时，`.fodelta/` 的提交历史按目录共享，并不按 session 隔离。某个 turn 的 checkpoint 可能包含其他 session 的并发改动；反过来，当前 session 即使没有任何文件写操作，也可能因为其他 session 的写入而被算出 changed files / artifacts。
- **待确认**：
  当前 session 没有任何文件写操作时，是否还有必要生成 artifacts？如果仍需生成，如何区分哪些改动确实由当前 session 产生，避免把其他 session 的写入误算到当前 session 名下。

## 2. 是否支持 JSON / XML 等格式的可视化视图

- **状态**：待评估
- **背景**：参考 [jsoncrack.com](https://github.com/AykutSarac/jsoncrack.com)，将 JSON、XML 等结构化文本渲染成可交互的图形/树状视图。
- **待确认**：
  是否在文件查看器中实现类似能力；如果需要，优先支持哪些格式（JSON / XML / YAML 等）、采用内联渲染还是独立视图，以及是否引入第三方库或自行实现。