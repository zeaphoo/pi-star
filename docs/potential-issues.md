# 潜在问题记录

这里记录已识别、但尚未决定是否处理或如何处理的潜在问题。

## 1. 多 session 并发时无文件写操作是否还要生成 artifacts

- **状态**：待讨论
- **相关模块**：checkpoints / artifacts（`docs/agents/checkpoints.md`）
- **问题描述**：
  当同一个目录下有多个 session 同时进行时，`.fodelta/` 的提交历史按目录共享，并不按 session 隔离。某个 turn 的 checkpoint 可能包含其他 session 的并发改动；反过来，当前 session 即使没有任何文件写操作，也可能因为其他 session 的写入而被算出 changed files / artifacts。
- **待确认**：
  当前 session 没有任何文件写操作时，是否还有必要生成 artifacts？如果仍需生成，如何区分哪些改动确实由当前 session 产生，避免把其他 session 的写入误算到当前 session 名下。
