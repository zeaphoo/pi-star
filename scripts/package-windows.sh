#!/usr/bin/env bash
# 构建 Windows 桌面应用：NSIS / MSI 安装包 + 便携 zip。
# 内嵌 pi-star.exe、Node、pi 包、agent-extension 和 MinGit；必须在 Git Bash / MSYS 下运行。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$("$ROOT/scripts/check-desktop-version.sh")"
DIST_DIR="${DIST_DIR:-$ROOT/dist/windows}"
RUNTIME_DIR="${PI_RUNTIME_DIR:-$ROOT/app/pi-runtime}"
BUNDLES="${TAURI_BUNDLES:-nsis,msi}"
INJECT_CONFIG="$ROOT/app/.bundle-resources.json"
APP_BIN="$ROOT/app/pi-star.exe"
PORTABLE_DIR=""

case "$(uname -s)" in
    MINGW* | MSYS* | CYGWIN*) ;;
    *) echo "package-windows.sh 仅在 Windows（Git Bash / MSYS）上运行" >&2; exit 1 ;;
esac

ROOT_WIN="$(cygpath -w "$ROOT")"
RUNTIME_WIN="$(cygpath -w "$RUNTIME_DIR")"

cleanup() {
    rm -f "$INJECT_CONFIG" "$APP_BIN"
    if [[ -n "$PORTABLE_DIR" ]]; then
        rm -rf "$PORTABLE_DIR"
    fi
}
trap cleanup EXIT

for command in cargo node npm curl tar; do
    command -v "$command" >/dev/null 2>&1 || { echo "缺少命令: $command" >&2; exit 1; }
done
if ! cargo tauri --version >/dev/null 2>&1; then
    echo "缺少 tauri-cli；请执行: cargo install tauri-cli --locked" >&2
    exit 1
fi

if [[ "${SKIP_UI_BUILD:-0}" != "1" ]]; then
    [[ -d "$ROOT/ui/node_modules" ]] || (cd "$ROOT/ui" && npm ci)
    (cd "$ROOT/ui" && PI_STAR_VERSION="$VERSION" npm run build)
fi
[[ -f "$ROOT/ui/dist/index.html" ]] || { echo "缺少 ui/dist/index.html" >&2; exit 1; }

case "$(uname -m)" in
    x86_64 | amd64) WIN_ARCH=x64 ;;
    aarch64 | arm64) WIN_ARCH=arm64 ;;
    *) echo "不支持的 Windows 架构: $(uname -m)" >&2; exit 1 ;;
esac

if [[ "${SKIP_PI_RUNTIME:-0}" != "1" ]]; then
    # Pass the native path: Node on Windows must not resolve an MSYS /d/...
    # path against the current drive.
    node "$ROOT/scripts/prepare-pi-runtime.mjs" --out "$RUNTIME_WIN" --platform win32 --arch "$WIN_ARCH"
fi
for path in "$RUNTIME_DIR/node.exe" "$RUNTIME_DIR/pi/package.json" "$RUNTIME_DIR/agent-extension/index.js" "$RUNTIME_DIR/bin/rg.exe" "$RUNTIME_DIR/bin/fd.exe" "$RUNTIME_DIR/bin/fodelta.exe" "$RUNTIME_DIR/bin/just.exe" "$RUNTIME_DIR/bin/pi.cmd" "$RUNTIME_DIR/bin/node.cmd" "$RUNTIME_DIR/python/python.exe"; do
    [[ -e "$path" ]] || { echo "pi 运行时缺少 $path" >&2; exit 1; }
done

(cd "$ROOT" && cargo build --release -p pi-star)
target_dir() {
    (cd "$1" && cargo metadata --no-deps --format-version 1 |
        node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')
}
ROOT_TARGET="$(target_dir "$ROOT")"
cp -f "$ROOT_TARGET/release/pi-star.exe" "$APP_BIN"

MSI_VERSION=""
if [[ "$VERSION" == *-* ]]; then
    core="${VERSION%%-*}"
    pre="${VERSION#*-}"
    build=1
    if [[ "$pre" =~ [0-9]+ ]]; then
        build="$((10#${BASH_REMATCH[0]}))"
    fi
    (( build > 65535 )) && build=65535
    MSI_VERSION="${core}.${build}"
fi

if [[ "${ROOT_WIN%%:*}" != "${RUNTIME_WIN%%:*}" ]]; then
    echo "Windows 资源 staging 必须与仓库同盘（当前 $ROOT_WIN vs $RUNTIME_WIN）。" >&2
    echo "Tauri 会丢掉资源路径的盘符；请把 PI_RUNTIME_DIR 放到仓库所在盘。" >&2
    exit 1
fi

node -e '
const fs = require("fs")
const path = require("path")
const [root, runtime, out, msi] = process.argv.slice(1)
const source = (...parts) => path.join(...parts)
const resources = {
  [source(root, "app", "pi-star.exe")]: "pi-star.exe",
  [source(runtime, "node.exe")]: "pi-runtime/node.exe",
  [source(runtime, "pi")]: "pi-runtime/pi",
  [source(runtime, "agent-extension")]: "pi-runtime/agent-extension",
  [source(runtime, "python")]: "pi-runtime/python",
  [source(runtime, "bin")]: "pi-runtime/bin",
  [source(runtime, "pi-runtime.json")]: "pi-runtime/pi-runtime.json",
  [source(runtime, "NODE-LICENSE")]: "pi-runtime/NODE-LICENSE",
  [source(runtime, "PI-NOTICE")]: "pi-runtime/PI-NOTICE",
  [source(runtime, "TOOLS-NOTICE.txt")]: "pi-runtime/TOOLS-NOTICE.txt",
  [source(root, "LICENSE")]: "LICENSE",
  [source(root, "NOTICE")]: "NOTICE",
}
for (const extra of ["git", "GIT-LICENSE.txt", "GIT-NOTICE.txt", "tool-licenses", "PYTHON-LICENSE.txt", "PYTHON-NOTICE.txt", "FODELTA-LICENSE"]) {
  const candidate = source(runtime, extra)
  if (fs.existsSync(candidate)) resources[candidate] = `pi-runtime/${extra}`
}
const config = { bundle: { resources } }
if (msi) config.bundle.windows = { wix: { version: msi } }
fs.writeFileSync(out, JSON.stringify(config))
' "$ROOT_WIN" "$RUNTIME_WIN" "$(cygpath -w "$INJECT_CONFIG")" "$MSI_VERSION"

(cd "$ROOT/app" && cargo tauri build --config "$(cygpath -w "$INJECT_CONFIG")" --bundles "$BUNDLES")
rm -f "$INJECT_CONFIG"

APP_TARGET="$(target_dir "$ROOT/app")"
APP_EXE="$APP_TARGET/release/PiStarApp.exe"
BUNDLE_DIR="$APP_TARGET/release/bundle"
[[ -f "$APP_EXE" ]] || { echo "未找到 $APP_EXE" >&2; exit 1; }

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"
PORTABLE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/pistar-portable.XXXXXX")"

shopt -s nullglob
installers=("$BUNDLE_DIR"/nsis/*.exe "$BUNDLE_DIR"/msi/*.msi)
shopt -u nullglob
[[ ${#installers[@]} -gt 0 ]] || { echo "Tauri bundler 未产出安装包（$BUNDLE_DIR）" >&2; exit 1; }

for file in "${installers[@]}"; do
    case "$file" in
        *.exe) out="pi-star-app_${VERSION}_windows_${WIN_ARCH}-setup.exe" ;;
        *.msi)
            locale="${file##*_}"
            out="pi-star-app_${VERSION}_windows_${WIN_ARCH}_${locale}"
            ;;
        *) out="$(basename "$file")" ;;
    esac
    cp -f "$file" "$DIST_DIR/$out"
done

# 便携版：两个 exe + pi-runtime 必须在同一目录（Windows 大小写不敏感，
# PiStarApp.exe 与 pi-star.exe 仍不同）。
cp -f "$APP_EXE" "$PORTABLE_DIR/PiStarApp.exe"
cp -f "$ROOT_TARGET/release/pi-star.exe" "$PORTABLE_DIR/pi-star.exe"
cp -R "$RUNTIME_DIR" "$PORTABLE_DIR/pi-runtime"
cat > "$PORTABLE_DIR/README.txt" <<TXT
Pi Star ${VERSION} portable (${WIN_ARCH})
=========================================

运行 / Run
  双击 PiStarApp.exe。无需安装、无需管理员权限。
  桌面壳会启动同目录的 pi-star.exe，并在托盘常驻。
  Double-click PiStarApp.exe. No installer or admin rights required.

目录 / Layout
  PiStarApp.exe        桌面应用
  pi-star.exe          本地服务（必须与 PiStarApp.exe 同目录）
  pi-runtime/          内置 Node、pi CLI、pi-star 扩展、fd/ripgrep/fodelta/just
  README.txt

数据 / Data
  桌面偏好：%APPDATA%\\net.quadhub.pi-star
  会话与设置：%USERPROFILE%\\.pi\\agent
  Back up %USERPROFILE%\\.pi\\agent to keep sessions and credentials.

命令执行 / Bash
  安装包已内置 MinGit（pi-runtime\git），无需另装 Git for Windows。
  The package bundles MinGit under pi-runtime\git; no separate Git install is needed.
  仍可用 PI_STAR_BASH 指向其他 bash.exe。

搜索与任务工具 / Search and task tools
  fd、ripgrep、fodelta、just 与 node 已内置在 pi-runtime\bin，pi 的 grep/find 与
  justfile 任务无需联网下载，终端面板也能直接调用。
  fd, ripgrep, fodelta, just and node ship in pi-runtime\bin, so pi's grep/find and
  the project's justfile tasks need no download, and a terminal panel can call them.

WebView2
  Windows 10 1803+ 通常已随 Edge 安装；缺失时请安装 Evergreen Bootstrapper。

未签名 / Unsigned
  安装包未做代码签名，SmartScreen 可能提示“未知发布者”。

退出 / Quit
  托盘菜单“退出”会同时停止 pi-star；只关窗口则留在托盘。
TXT

PORTABLE_WIN="$(cygpath -w "$PORTABLE_DIR")"
ZIP_WIN="$(cygpath -w "$DIST_DIR/pi-star-app_${VERSION}_windows_${WIN_ARCH}_portable.zip")"
powershell.exe -NoProfile -NonInteractive -Command \
    "Compress-Archive -Path '$PORTABLE_WIN\\*' -DestinationPath '$ZIP_WIN' -Force" >/dev/null

for name in PiStarApp.exe pi-star.exe pi-runtime/node.exe pi-runtime/pi/package.json pi-runtime/agent-extension/index.js pi-runtime/agent-extension/subagent-child.js pi-runtime/bin/rg.exe pi-runtime/bin/fd.exe pi-runtime/bin/fodelta.exe pi-runtime/bin/just.exe pi-runtime/bin/pi.cmd pi-runtime/python/python.exe; do
    [[ -e "$PORTABLE_DIR/$name" ]] || { echo "便携包缺少 $name" >&2; exit 1; }
done
rm -rf "$PORTABLE_DIR"
PORTABLE_DIR=""

SEVEN_ZIP=""
if command -v 7z >/dev/null 2>&1; then
    SEVEN_ZIP=7z
elif [[ -x "/c/Program Files/7-Zip/7z.exe" ]]; then
    SEVEN_ZIP="/c/Program Files/7-Zip/7z.exe"
fi
for file in "$DIST_DIR"/*-setup.exe; do
    [[ -f "$file" ]] || continue
    if [[ -z "$SEVEN_ZIP" ]]; then
        echo "WARN: 未找到 7-Zip，跳过 $file 内容断言" >&2
        continue
    fi
    # 7-Zip prints native separators inside NSIS; normalize before matching.
    listing="$("$SEVEN_ZIP" l "$file" 2>/dev/null | tr '\\' '/' || true)"
    for name in PiStarApp.exe pi-star.exe pi-runtime/node.exe pi-runtime/pi/package.json pi-runtime/agent-extension/index.js pi-runtime/agent-extension/subagent-child.js pi-runtime/bin/rg.exe pi-runtime/bin/fd.exe pi-runtime/bin/fodelta.exe pi-runtime/bin/just.exe pi-runtime/bin/pi.cmd pi-runtime/python/python.exe; do
        grep -qi "$name" <<<"$listing" || { echo "安装包 ${file##*/} 缺少 $name" >&2; exit 1; }
    done
done

echo "生成完成："
ls -lh "$DIST_DIR"
