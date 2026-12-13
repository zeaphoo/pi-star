#!/usr/bin/env bash
# 构建 Linux 桌面应用（deb + AppImage），并内嵌 pi-star、pi 与 agent-extension。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="$("$ROOT/scripts/check-desktop-version.sh")"
DIST_DIR="${DIST_DIR:-$ROOT/dist/linux-app}"
RUNTIME_DIR="${PI_RUNTIME_DIR:-$ROOT/app/pi-runtime}"
INJECT_CONFIG="$ROOT/app/.bundle-resources.json"
APP_BIN="$ROOT/app/pi-star"

cleanup() {
    rm -f "$INJECT_CONFIG" "$APP_BIN"
}
trap cleanup EXIT

for command in cargo node npm curl tar dpkg-deb; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "缺少命令: $command" >&2
        exit 1
    fi
done
if ! cargo tauri --version >/dev/null 2>&1; then
    echo "缺少 tauri-cli；请执行: cargo install tauri-cli --locked" >&2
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
    node "$ROOT/scripts/prepare-pi-runtime.mjs" --out "$RUNTIME_DIR" --platform linux --arch "$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/')"
fi
for path in "$RUNTIME_DIR/node" "$RUNTIME_DIR/pi/package.json" "$RUNTIME_DIR/agent-extension/index.js" "$RUNTIME_DIR/bin/rg" "$RUNTIME_DIR/bin/fd" "$RUNTIME_DIR/bin/fodelta" "$RUNTIME_DIR/bin/just" "$RUNTIME_DIR/bin/pi" "$RUNTIME_DIR/bin/node" "$RUNTIME_DIR/python/bin/python3"; do
    [[ -e "$path" ]] || { echo "pi 运行时缺少 $path；先执行 scripts/prepare-pi-runtime.mjs" >&2; exit 1; }
done

(cd "$ROOT" && cargo build --release -p pi-star)
target_dir() {
    (cd "$1" && cargo metadata --no-deps --format-version 1 |
        node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).target_directory))')
}
ROOT_TARGET="$(target_dir "$ROOT")"
cp -f "$ROOT_TARGET/release/pi-star" "$APP_BIN"

node -e '
const fs = require("fs")
const [root, runtime, out] = process.argv.slice(1)
const fsExists = (p) => fs.existsSync(p)
const resources = {
  [`${root}/app/pi-star`]: "pi-star",
  [`${runtime}/node`]: "pi-runtime/node",
  [`${runtime}/pi`]: "pi-runtime/pi",
  [`${runtime}/agent-extension`]: "pi-runtime/agent-extension",
  [`${runtime}/python`]: "pi-runtime/python",
  [`${runtime}/bin`]: "pi-runtime/bin",
  [`${runtime}/pi-runtime.json`]: "pi-runtime/pi-runtime.json",
  [`${runtime}/NODE-LICENSE`]: "pi-runtime/NODE-LICENSE",
  [`${runtime}/PI-NOTICE`]: "pi-runtime/PI-NOTICE",
  [`${runtime}/TOOLS-NOTICE.txt`]: "pi-runtime/TOOLS-NOTICE.txt",
  [`${root}/LICENSE`]: "LICENSE",
  [`${root}/NOTICE`]: "NOTICE",
}
for (const extra of ["git", "GIT-LICENSE.txt", "GIT-NOTICE.txt", "tool-licenses", "PYTHON-LICENSE.txt", "PYTHON-NOTICE.txt", "FODELTA-LICENSE"]) {
  if (fsExists(`${runtime}/${extra}`)) resources[`${runtime}/${extra}`] = `pi-runtime/${extra}`
}
fs.writeFileSync(out, JSON.stringify({ bundle: { resources } }))
' "$ROOT" "$RUNTIME_DIR" "$INJECT_CONFIG"

export APPIMAGE_EXTRACT_AND_RUN=1
APP_TARGET="$(target_dir "$ROOT/app")"
BUNDLE_DIR="$APP_TARGET/release/bundle"
rm -rf "$BUNDLE_DIR/appimage" "$BUNDLE_DIR/appimage_deb" "$DIST_DIR"
mkdir -p "$DIST_DIR"

(cd "$ROOT/app" && cargo tauri build --config "$INJECT_CONFIG" --bundles deb,appimage)
rm -f "$INJECT_CONFIG"

# Debian reads `-` in a version as the start of the package revision, so a
# prerelease written `0.1.0-rc.7` means upstream 0.1.0 with revision rc.7 — and
# sorts *after* 0.1.0, which would make the stable release look like a
# downgrade. `~` sorts before every other character, so `0.1.0~rc.7` is the
# prerelease of 0.1.0 it is meant to be.
debian_version() {
    local version="$1"
    # Through a variable: bash tilde-expands a literal `~` in the replacement
    # of ${version//-/~/}, which turns it into $HOME (valid on no Debian
    # version, and sed then fails on the slash it brings).
    local tilde='~'
    printf '%s\n' "${version//-/$tilde}"
}

case "$(uname -m)" in
    x86_64) LINUX_ARCH=amd64 ;;
    aarch64 | arm64) LINUX_ARCH=arm64 ;;
    *) LINUX_ARCH="$(uname -m)" ;;
esac

shopt -s nullglob
debs=("$BUNDLE_DIR"/deb/*.deb)
appimages=("$BUNDLE_DIR"/appimage/*.AppImage)
shopt -u nullglob
[[ ${#debs[@]} -gt 0 && ${#appimages[@]} -gt 0 ]] || {
    echo "Tauri bundler 未产出 deb/AppImage（$BUNDLE_DIR）" >&2
    exit 1
}

for file in "${appimages[@]}"; do
    cp -f "$file" "$DIST_DIR/pi-star-app_${VERSION}_linux_${LINUX_ARCH}.AppImage"
done

# Tauri 的包名来自 productName（PiStar → pi-star）。统一改成 pi-star-app，
# 避免和独立服务包同名；本仓库不发布服务包。
for file in "${debs[@]}"; do
    version="$(dpkg-deb -f "$file" Version)"
    deb_version="$(debian_version "$version")"
    if [[ "$deb_version" == */* ]] || ! dpkg --validate-version "$deb_version" 2>/dev/null; then
        echo "deb 版本号非法：$deb_version（原始 $version）" >&2
        exit 1
    fi
    arch="$(dpkg-deb -f "$file" Architecture)"
    work="$(mktemp -d)"
    dpkg-deb -R "$file" "$work"
    sed -i 's/^Package: .*/Package: pi-star-app/' "$work/DEBIAN/control"
    if [[ "$deb_version" != "$version" ]]; then
        sed -i "s/^Version: .*/Version: $deb_version/" "$work/DEBIAN/control"
    fi
    out="$DIST_DIR/pi-star-app_${deb_version}_linux_${arch}.deb"
    dpkg-deb --root-owner-group -b "$work" "$out" >/dev/null
    rm -rf "$work"
    pkg="$(dpkg-deb -f "$out" Package)"
    [[ "$pkg" == "pi-star-app" ]] || { echo "deb 包名错误：$pkg" >&2; exit 1; }
    written="$(dpkg-deb -f "$out" Version)"
    [[ "$written" == "$deb_version" ]] || { echo "deb 版本错误：$written（期望 $deb_version）" >&2; exit 1; }
    if [[ "$version" == *-* ]] && ! dpkg --compare-versions "$deb_version" lt "${version%%-*}"; then
        echo "deb 预发布版本没有排在正式版之前：$deb_version" >&2
        exit 1
    fi
    listing="$(dpkg-deb -c "$out")"
    for path in usr/lib/PiStar/pi-star usr/lib/PiStar/pi-runtime/node usr/lib/PiStar/pi-runtime/pi/package.json usr/lib/PiStar/pi-runtime/agent-extension/index.js usr/lib/PiStar/pi-runtime/agent-extension/subagent-child.js usr/lib/PiStar/pi-runtime/python/bin/python3 usr/lib/PiStar/pi-runtime/bin/fodelta usr/lib/PiStar/pi-runtime/bin/just usr/lib/PiStar/pi-runtime/bin/node; do
        grep -q "$path$" <<<"$listing" || { echo "deb 缺少 $path" >&2; exit 1; }
    done
    rm -f "$file"
done

echo "生成完成："
ls -lh "$DIST_DIR"
