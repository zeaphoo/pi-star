# Design

## Context

项目当前名称只在 `state/session-state.json` 的 `projectNames`（会话侧边栏 UI 状态）里，工作区布局
另存 `state/workspaces/<hash>.json` 且会被 LRU 清理；`localStorage` 只适合做设备偏好。项目名称与
颜色需要在所有浏览器一致、不能随工作区清理丢失，也不能写进项目 `.pi/` 污染仓库。

## Decisions

1. 新增 `<data_dir>/state/project-settings.json`，结构
   `{version, revision, projects: {key: {appearance?: {name?, color?}, updatedAt?, ...}}}`。
   未知字段保留，顶层 `appearance` 外暂不开放其他可写字段；未来 `defaults` 等直接加 section。
2. `GET /api/project-settings` 返回整份文档；`PATCH /api/project-settings` 按字段原子合并
   `appearance.name`/`appearance.color`，递增 `revision`。文件写用原子写 + 进程互斥 +
   `locks/project-settings.lock` 跨进程锁；损坏文件写时改为 `.corrupt-<ms>` 隔离。
3. 启动迁移顺序：先迁旧会话 UI 状态文件到 `<data_dir>`，再把其中 `projectNames` 导入项目设置并
   从会话状态移除；新名称优先，重复运行幂等，失败保留旧字段。
4. 颜色保存语义 id（8 色），`globals.css` 的 `:root` 定义浅色值、`html.dark` 定义深色值；新增
   `project-color-contrast.test.mjs` 校验全部主题与四个表面。颜色为分类色，不使用状态 token。
5. 客户端 `useProjectSettings` 缓存 localStorage `pi-star:project-settings:v1`，GET 后覆盖；PATCH
   先乐观更新，失败回滚目标项目；focus/visibilitychange 时在无写入进行中重读。
6. UI：项目菜单（`SessionSidebar`）加入颜色快捷面板与“项目设置…”；`ProjectContextBar` 菜单也
   打开同一弹层；`ProjectSettingsDialog` 懒加载编辑名称与颜色；名称颜色通过 `data-project-color`
   属性挂到既有名称节点，不改变无颜色时的 DOM。
7. `projectNames` 与旧 `rename-project` action 在会话状态中保留读取兼容/旧格式解析，UI 不再写入；
   显示时先读项目设置名称，再回退旧 `uiState.projectNames`。

## Risks / Trade-offs

- 旧客户端若仍调用会话 UI 状态的 `rename-project`，会写入已移除的字段；新版本显示以项目设置为准，
  后续可移除该 action。
- PATCH 采用字段级合并避免两标签页改不同字段互相覆盖；同时改同一字段按后到者胜出。
