#!/usr/bin/env bash
# 构建基于 Electron/Chromium 的独立桌面壳，打包名称与 Tauri 版完全分开。
# 产物在 dist/electron/，包含 pi-star、pi-runtime 和 Electron 运行时。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$("$ROOT/scripts/check-desktop-version.sh")"
DIST_DIR="${DIST_DIR:-$ROOT/dist/electron}"
RUNTIME_DIR="${PI_RUNTIME_DIR:-$ROOT/app/pi-runtime}"
ELECTRON_DIR="$ROOT/electron"
APP_BIN="$ROOT/app/pi-star"

case "$(uname -s)" in
    Linux*) SHELL_PLATFORM=linux; RUNTIME_PLATFORM=linux ;;
    Darwin*) SHELL_PLATFORM=mac; RUNTIME_PLATFORM=darwin ;;
    MINGW* | MSYS* | CYGWIN*) SHELL_PLATFORM=win; RUNTIME_PLATFORM=win32 ;;
    *) echo "不支持的平台: $(uname -s)" >&2; exit 1 ;;
esac

case "$(uname -m)" in
    x86_64 | amd64) NODE_ARCH=x64; EB_ARCH=x64; LINUX_ARCH=amd64 ;;
    aarch64 | arm64) NODE_ARCH=arm64; EB_ARCH=arm64; LINUX_ARCH=arm64 ;;
    *) echo "不支持的架构: $(uname -m)" >&2; exit 1 ;;
esac

if [[ "$SHELL_PLATFORM" == "win" ]]; then
    APP_BIN="$ROOT/app/pi-star.exe"
fi

cleanup() {
    rm -f "$ROOT/app/pi-star" "$ROOT/app/pi-star.exe"
}
trap cleanup EXIT

for command in cargo node npm curl tar; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "缺少命令: $command" >&2
        exit 1
    fi
done
if [[ "$SHELL_PLATFORM" == "linux" ]] && ! command -v dpkg-deb >/dev/null 2>&1; then
    echo "缺少命令: dpkg-deb" >&2
    exit 1
fi

electron_version="$(node -e 'process.stdout.write(require(process.argv[1]).version)' "$ELECTRON_DIR/package.json")"
if [[ "$electron_version" != "$VERSION" ]]; then
    echo "electron/package.json 版本 $electron_version 与桌面版本 $VERSION 不一致" >&2
    exit 1
fi

if [[ "${SKIP_UI_BUILD:-0}" != "1" ]]; then
    if [[ ! -d "$ROOT/ui/node_modules" ]]; then
        (cd "$ROOT/ui" && npm ci)
    fi
    (cd "$ROOT/ui" && PI_STAR_VERSION="$VERSION" npm run build)
fi
[[ -f "$ROOT/ui/dist/index.html" ]] || { echo "缺少 ui/dist/index.html" >&2; exit 1; }

if [[ "${SKIP_PI_RUNTIME:-0}" != "1" ]]; then
    runtime_arg="$RUNTIME_DIR"
    if [[ "$SHELL_PLATFORM" == "win" ]]; then
        runtime_arg="$(cygpath -w "$RUNTIME_DIR")"
    fi
    node "$ROOT/scripts/prepare-pi-runtime.mjs" --out "$runtime_arg" --platform "$RUNTIME_PLATFORM" --arch "$NODE_ARCH"
fi
if [[ "$SHELL_PLATFORM" == "win" ]]; then
    required=(
        "$RUNTIME_DIR/node.exe" "$RUNTIME_DIR/pi/package.json"
        "$RUNTIME_DIR/agent-extension/index.js" "$RUNTIME_DIR/agent-extension/subagent-child.js"
        "$RUNTIME_DIR/bin/rg.exe" "$RUNTIME_DIR/bin/fd.exe" "$RUNTIME_DIR/bin/fodelta.exe"
        "$RUNTIME_DIR/bin/just.exe" "$RUNTIME_DIR/bin/pi" "$RUNTIME_DIR/bin/node"
        "$RUNTIME_DIR/bin/pi.cmd" "$RUNTIME_DIR/bin/node.cmd"
        "$RUNTIME_DIR/python/python.exe"
    )
else
    required=(
        "$RUNTIME_DIR/node" "$RUNTIME_DIR/pi/package.json"
        "$RUNTIME_DIR/agent-extension/index.js" "$RUNTIME_DIR/agent-extension/subagent-child.js"
        "$RUNTIME_DIR/bin/rg" "$RUNTIME_DIR/bin/fd" "$RUNTIME_DIR/bin/fodelta"
        "$RUNTIME_DIR/bin/just" "$RUNTIME_DIR/bin/pi" "$RUNTIME_DIR/bin/node"
        "$RUNTIME_DIR/python/bin/python3"
    )
fi
for path in "${required[@]}"; do
    [[ -e "$path" ]] || { echo "pi 运行时缺少 $path；先执行 scripts/prepare-pi-runtime.mjs" >&2; exit 1; }
done

(cd "$ROOT" && cargo build --release -p pi-star)
target_dir() {
    (cd "$1" && cargo metadata --no-deps --format-version 1 |
        node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')
}
ROOT_TARGET="$(target_dir "$ROOT")"
if [[ "$SHELL_PLATFORM" == "win" ]]; then
    cp -f "$ROOT_TARGET/release/pi-star.exe" "$APP_BIN"
else
    cp -f "$ROOT_TARGET/release/pi-star" "$APP_BIN"
fi

if [[ ! -d "$ELECTRON_DIR/node_modules" ]]; then
    (cd "$ELECTRON_DIR" && npm ci)
fi

rm -rf "$DIST_DIR"
mkdir -p "$DIST_DIR"

eb_args=(
    "--$EB_ARCH"
    "--publish" "never"
    "-c.directories.output=$DIST_DIR"
)
case "$SHELL_PLATFORM" in
    linux) eb_args+=(--linux deb AppImage) ;;
    mac) eb_args+=(--mac dmg) ;;
    win) eb_args+=(--win nsis) ;;
esac
(cd "$ELECTRON_DIR" && npx electron-builder "${eb_args[@]}")

if [[ "$SHELL_PLATFORM" == "linux" && "$EB_ARCH" == "x64" ]]; then
    shopt -s nullglob
    for file in "$DIST_DIR"/*_linux_x64.* "$DIST_DIR"/*_linux_x86_64.*; do
        base="${file%.*}"
        ext="${file##*.}"
        suffix="${base##*_linux_}"
        mv -f "$file" "${base%_linux_"$suffix"}_linux_${LINUX_ARCH}.${ext}"
    done
    shopt -u nullglob
fi

if [[ "$SHELL_PLATFORM" == "linux" ]]; then
    shopt -s nullglob
    debs=("$DIST_DIR"/pi-star-desktop_*_linux_"${LINUX_ARCH}".deb)
    shopt -u nullglob
    [[ ${#debs[@]} -eq 1 ]] || { echo "未找到 pi-star-desktop deb 产物" >&2; exit 1; }
    deb="${debs[0]}"
    pkg="$(dpkg-deb -f "$deb" Package)"
    [[ "$pkg" == "pi-star-desktop" ]] || { echo "deb 包名错误：$pkg" >&2; exit 1; }
    deb_version="$(dpkg-deb -f "$deb" Version)"
    [[ "$deb_version" == "$VERSION" ]] || { echo "deb 版本错误：$deb_version（期望 $VERSION）" >&2; exit 1; }
    listing="$(dpkg-deb -c "$deb")"
    for path in \
        resources/pi-star \
        resources/pi-runtime/node \
        resources/pi-runtime/pi/package.json \
        resources/pi-runtime/agent-extension/index.js \
        resources/pi-runtime/python/bin/python3 \
        resources/pi-runtime/bin/fodelta \
        resources/pi-runtime/bin/just \
        resources/ui/index.html; do
        grep -Eq "${path}( -> .*)?$" <<<"$listing" || { echo "deb 缺少 $path" >&2; exit 1; }
    done
elif [[ "$SHELL_PLATFORM" == "mac" ]]; then
    shopt -s nullglob
    dmgs=("$DIST_DIR"/pi-star-desktop_*_macos_*.dmg)
    shopt -u nullglob
    [[ ${#dmgs[@]} -eq 1 ]] || { echo "未找到 pi-star-desktop dmg 产物" >&2; exit 1; }
elif [[ "$SHELL_PLATFORM" == "win" ]]; then
    shopt -s nullglob
    exes=("$DIST_DIR"/pi-star-desktop_*_windows_*.exe)
    shopt -u nullglob
    [[ ${#exes[@]} -eq 1 ]] || { echo "未找到 pi-star-desktop exe 产物" >&2; exit 1; }
fi

rm -rf "$DIST_DIR/linux-unpacked" "$DIST_DIR/win-unpacked" "$DIST_DIR/mac" \
    "$DIST_DIR"/mac-* "$DIST_DIR/builder-debug.yml"

echo "生成完成："
ls -lh "$DIST_DIR"
