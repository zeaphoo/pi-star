# 桌面打包

[English](README.md) · **简体中文**

Pi Star 只发布**桌面应用**，不再提供单独的 Linux 服务包。每个安装包都包含：

| 内容 | 位置 |
| --- | --- |
| 桌面壳 | `PiStarApp` / `PiStarApp.exe` / `PiStar.app` |
| pi-star 服务 | 资源目录下的 `pi-star`（Windows 与壳同目录） |
| Node 运行时 | `pi-runtime/node`（Windows `node.exe`） |
| pi CLI | `pi-runtime/pi/`（`@earendil-works/pi-coding-agent` + 生产依赖） |
| pi-star 扩展 | `pi-runtime/agent-extension/`（`index.js`、`subagent.js`、`subagent-child.js`、`package.json`） |
| `pi`、`node` 启动器（Windows 另有 `pi.cmd`、`node.cmd`）、fd、ripgrep、fodelta 与 just | `pi-runtime/bin/`（前置到 PATH） |
| CPython（含 pip、venv） | `pi-runtime/python/`（`python3`/`python.exe`；Linux/macOS 追加到 PATH，Windows 前置，另有 `PI_STAR_PYTHON`） |
| MinGit（仅 Windows） | `pi-runtime/git/`（Git Bash、git、coreutils） |

Linux 安装位置为 `/usr/lib/PiStar/`，macOS 为 `Contents/Resources/`，Windows 为安装目录。
`pi-star` 启动时会在自身同目录查找 `pi-runtime/`，因此安装后无需单独安装 Node 或 pi。

## 版本

`packaging/pi-runtime.json` 固定内置运行时：

```json
{
  "node": "22.20.0",
  "pi": "1.11.0",
  "python": "3.13.18",
  "pythonBuild": "20261210",
  "fd": "10.5.2",
  "ripgrep": "16.0.0",
  "fodelta": "0.6.0",
  "just": "1.59.0",
  "minGit": "2.56.0.4",
  "minGitTag": "v2.56.0.windows.4"
}
```

`pythonBuild` 是 [python-build-standalone](https://github.com/astral-sh/python-build-standalone)
的发布号；解压其 `install_only_stripped` 包后会删掉 `share/`、tkinter/idle 及其 Tcl/Tk 数据
（约 19 MB，MCP 服务器用不到）。升级 pi/Node/Python/fd/ripgrep/fodelta/just/MinGit 时同时更新此文件并重新打包。Windows 目标机器不需要预装
Git for Windows；`pi-star` 会使用 `pi-runtime/git/bin/bash.exe`，并把 `git`/`cmd`/`usr/bin` 等目录
加入子进程 PATH。`scripts/check-desktop-version.sh` 校验
`app/Cargo.toml`、`app/tauri.conf.json`、`electron/package.json` 与 workspace 版本；发布 tag 必须是 `v<version>`。

## 本机构建

```bash
./scripts/check-desktop-version.sh
./scripts/package-desktop.sh              # 当前平台
# 或分别执行：
./scripts/package-linux-app.sh            # deb + AppImage
./scripts/package-windows.sh              # NSIS + MSI + portable zip（Git Bash）
./scripts/package-mac.sh                  # .app + dmg
./scripts/package-electron.sh             # 可选 Chromium/Electron 壳（当前平台，dist/electron）
```

常用环境变量：

- `SKIP_UI_BUILD=1`：复用已有 `ui/dist`。
- `SKIP_PI_RUNTIME=1`：复用 `app/pi-runtime`（必须与当前平台/架构匹配）。
- `PI_RUNTIME_DIR=...`：自定义运行时 staging 目录。
- `TAURI_BUNDLES=deb` / `nsis`：只出部分安装包。
- `DIST_DIR=...`：自定义输出目录。
- `MAC_SIGN_IDENTITY=...`：macOS 签名身份。
- `DMG_CREATE_ATTEMPTS=...` / `DMG_CREATE_DELAY=...`：`hdiutil create` 因运行环境繁忙失败时的
  重试次数（默认 5 次）与间隔（默认 5 秒）。
- deb 的 `Version` 与文件名把预发布写成 `~`：`0.1.0-rc.7` 打包为 `0.1.0~rc.7`，这样 apt 认为它是
  `0.1.0` 的预发布，而不是比 `0.1.0` 更新的版本。AppImage 保留清单里的写法，没有这条规则。

运行时准备脚本也可以单独执行：

```bash
node scripts/prepare-pi-runtime.mjs --out app/pi-runtime --platform linux --arch x64
node scripts/prepare-pi-runtime.mjs --out app/pi-runtime --platform win32 --arch x64
node scripts/prepare-pi-runtime.mjs --out app/pi-runtime --platform darwin --arch arm64
```

它从 nodejs.org 下载固定版本 Node，`npm pack` 固定版本 pi，`npm install --omit=dev`
安装生产依赖，复制 `agent-extension/`，下载固定版本的 fd/ripgrep/fodelta/just 放进 `bin/`，并在同目录生成
`pi` / `pi.cmd` 启动器；Windows 上
还会解压 MinGit。`pi-star` 会把 `pi-runtime/bin` 前置到子进程 PATH，pi 的 `grep`/`find` 直接
使用内置二进制，不再在首次调用时联网下载（离线或防火墙环境会失败）。已准备且元数据一致时
自动跳过。MinGit 采用 GPL-2.0，安装包内附带 `GIT-LICENSE.txt`/`GIT-NOTICE.txt`，源码地址
为 <https://github.com/git-for-windows/git>。fd/ripgrep/fodelta/just 的许可证位于
`pi-runtime/tool-licenses/`，版本与上游地址记录在 `TOOLS-NOTICE.txt`。安装包同时带上项目的
`LICENSE`（Apache-2.0）与 `NOTICE`（含 pi-web、pi-rust 的 MIT 署名和字体许可），落在资源目录
（Linux `/usr/lib/PiStar/`、macOS `Contents/Resources/`、Windows 与主程序同目录）。

## 产物命名

| 平台 | 产物 |
| --- | --- |
| Windows | `pi-star-app_<ver>_windows_<arch>-setup.exe`、`..._<locale>.msi`、`..._portable.zip` |
| macOS | `pi-star-app_<ver>_macos_<arch>.dmg` |
| Pi Star Desktop (Linux，Release) | `pi-star-desktop_<ver>_linux_<arch>.deb`、`.AppImage` |
| Tauri Linux（本地构建） | `pi-star-app_<ver>_linux_<arch>.deb`、`.AppImage` |
| Pi Star Desktop (macOS) | `pi-star-desktop_<ver>_macos_<arch>.dmg` |
| Pi Star Desktop (Windows) | `pi-star-desktop_<ver>_windows_<arch>.exe` |

可选的 Electron 壳以 `pi-star-desktop`（`PiStarDesktop`）为包名单独打包，使用独立的
`net.quadhub.pi-star-desktop` Chromium 配置目录与 `dist/electron/` 输出；`desktop.toml` 与日志与
Tauri 版共享在 `net.quadhub.pi-star/`，因此两版可并存安装并沿用同一端口配置。Windows 主程序是 `PiStarApp.exe`，与 `pi-star.exe` 在忽略大小写后仍不同。便携 zip 内两个 exe
与 `pi-runtime/` 同目录。`pi/node_modules` 路径较深，Windows 构建机建议启用 long paths
（`git config --global core.longpaths true` 与注册表 `LongPathsEnabled=1`）；CI 已自动开启。
Windows 的 `PI_RUNTIME_DIR` 必须与仓库位于同一盘符：Tauri 规范化资源路径时会丢掉盘符，
跨盘路径会在构建时被解析到错误位置。打包脚本会提前校验并报错。

## CI / Release

`.github/workflows/ci.yml` 在 Linux 跑 Rust workspace + 桌面壳测试、UI 测试/构建，并在
Linux/Windows/macOS 做桌面壳编译检查。

`.github/workflows/release.yml` 由 `v*` 标签触发（也可手动触发）：

1. 校验 tag、版本清单，以及 `CHANGELOG.md` 中存在 `## [<version>]` 段落；
2. Linux 产出 `pi-star-desktop` 的 deb + AppImage（Tauri/WebKitGTK 的 Linux 壳仍可通过 `./scripts/package-linux-app.sh` 本地构建）；
3. Windows 产出 Tauri 版的 NSIS、MSI 与 portable zip，以及 Pi Star Desktop 的 NSIS `.exe`；
4. macOS 分别在 Intel/Apple Silicon runner 产出 Tauri 版 dmg 与 Pi Star Desktop 的 dmg；
5. 用 `scripts/release-notes.sh` 抽取 CHANGELOG 段落作为正文，汇总并创建 GitHub Release
   （手动触发时 `publish=false` 只上传 artifacts）。

发布前先更新 `CHANGELOG.md`：

```markdown
## [0.1.0] - 2026-10-31
### Added
- ...
```

### macOS 签名与公证

官方 Release 的 macOS 包（包括 Tauri 版与 Pi Star Desktop）已签名、公证并钉票，用户首次启动无需额外操作。本地构建未配置
secrets 时产出**未签名** dmg。签名与公证由以下 secrets 驱动：

| secret | 说明 |
| --- | --- |
| `MAC_CERT_P12_BASE64` | Developer ID Application 证书 + 完整链 |
| `MAC_CERT_PASSWORD` | p12 口令 |
| `MAC_SIGN_IDENTITY` | 签名身份全名 |
| `MAC_NOTARY_API_KEY_ID` | App Store Connect API key id |
| `MAC_NOTARY_API_ISSUER_ID` | issuer id |
| `MAC_NOTARY_API_KEY_P8_BASE64` | .p8 私钥（base64） |

签名时会给内置 Node 加 JIT/unsigned-memory entitlements（见
`packaging/macos/entitlements.plist`），并对 `pi-runtime` 下所有 Mach-O 先签名，再签外层
`.app`；公证脚本会公证 app、钉票、重建 dmg、再公证 dmg。`stapler` 从 Apple CloudKit 取票时
可能遇到瞬时网络错误（Error 65/68、NSURLError -1005）；脚本默认重试 4 次、间隔 20 秒，可用
`STAPLER_RETRIES` / `STAPLER_RETRY_DELAY` 调整。

## Windows 的 bash

Agent 的 `bash` 工具在 Windows 上优先使用安装包内置的 MinGit，不会回退到 `cmd.exe`，
也不会使用 WSL 的 `System32\bash.exe`。探测顺序：

1. 内置 `pi-runtime/git/bin/bash.exe`（或 `PI_STAR_GIT_HOME`）；
2. `PI_STAR_BASH`，兼容 `PI_DESKTOP_BASH`；
3. 从 PATH 上的 `git.exe` 推导 `Git\bin\bash.exe` / `Git\usr\bin\bash.exe`；
4. `ProgramFiles`、`ProgramFiles(x86)`、`ProgramW6432`、`LocalAppData\Programs` 下的
   `Git\bin\bash.exe`；
5. `where bash.exe`，排除 `System32` 的 WSL 启动器。

找到后使用 `bash --noprofile --norc -c`，并以 `CREATE_NO_WINDOW` 启动。终端面板仍默认使用
PowerShell（可用 `SHELL` 覆盖）。
