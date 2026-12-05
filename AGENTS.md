# Agent instructions

## Changelog and releases

Every user-visible change must be recorded in the `Unreleased` section of `CHANGELOG.md`.

- **English first, Chinese second.** Write the whole release section in English under the
  `Added` / `Changed` / `Fixed` headings, then repeat the same items in Chinese in one block at
  the end of the section (`### 中文`, grouped as `**新增**` / `**变更**` / `**修复**`). Do not
  interleave the two languages item by item.
- **Describe the goal and the effect.** Keep each item to one or two sentences about what the
  user gets or what no longer breaks. Do not name files, functions, flags or internal mechanics
  unless they are part of the user-facing contract.
- **Be concise.** Group related commits into one item; do not enumerate commits or
  implementation steps.
- **Release.** When cutting a version, move `Unreleased` to `## [x.y.z] - YYYY-MM-DD`, keep the
  English-then-Chinese order, update every version manifest (`Cargo.toml`, `Cargo.lock`,
  `app/Cargo.toml`, `app/Cargo.lock`, `app/tauri.conf.json`, `ui/package.json`,
  `ui/package-lock.json`), commit as `chore(release): x.y.z`, tag `vx.y.z`, and push both the
  commit and the tag.

Example:

```markdown
### Added

- **Bundled model catalog** — a fresh install can list and use a provider's models as soon as
  it has a key.

### 中文

**新增**

- **内置模型目录**：新安装只要填好 key 就能直接看到并使用该提供商的模型。
```
