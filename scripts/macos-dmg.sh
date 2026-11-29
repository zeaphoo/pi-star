#!/usr/bin/env bash
# Shared by package-mac.sh and notarize-mac.sh: build the distributable DMG.
#
# `hdiutil create -srcfolder` builds a temporary read/write image, attaches it,
# copies the staging folder in, detaches it and converts it to UDZO. On a busy
# CI runner that sequence fails with `hdiutil: create failed - Resource busy`:
# Spotlight's mdworker starts indexing the freshly copied (and code-signed)
# bundle while the image is still attached, and the detach is refused. It is
# timing, not state: the same call succeeds a moment later, and `-nospotlight`
# keeps the indexer away from the volume in the first place. A volume left
# behind by a failed attempt (or by an earlier run on the same runner) is
# detached first, since a mounted "Pi Star" is reason enough for the name to be
# busy.

# How many times to try, and how long to wait between attempts.
DMG_CREATE_ATTEMPTS="${DMG_CREATE_ATTEMPTS:-5}"
DMG_CREATE_DELAY="${DMG_CREATE_DELAY:-5}"

# Flags the running hdiutil understands, filled in on first use (`create` with
# no arguments prints its options). Kept as an array expanded the bash 3.2 way,
# since macOS ships bash 3.2 and `set -u` treats an empty array as unset.
DMG_CREATE_FLAGS=()
DMG_CREATE_FLAGS_READY=""

dmg_create_flags() {
    [[ -n "$DMG_CREATE_FLAGS_READY" ]] && return 0
    DMG_CREATE_FLAGS_READY=1
    if hdiutil create 2>&1 | grep -q -- "-nospotlight"; then
        DMG_CREATE_FLAGS+=("-nospotlight")
    fi
}

# Detach every mounted volume a previous attempt may have left behind.
detach_dmg_volumes() {
    local volume
    for volume in "/Volumes/Pi Star" "/Volumes/Pi Star 1" "/Volumes/Pi Star 2"; do
        if [[ -d "$volume" ]]; then
            hdiutil detach "$volume" -force >/dev/null 2>&1 || true
        fi
    done
}

# create_dmg <staging folder> <destination dmg>
#
# Writes beside the destination and renames on success: a half-written image is
# never left under the artifact's name, and each retry starts from a clean path.
create_dmg() {
    local stage="$1" destination="$2"
    local directory name temporary attempt
    directory="$(dirname "$destination")"
    name="$(basename "$destination")"
    temporary="$directory/.$name.partial.dmg"
    dmg_create_flags
    for ((attempt = 1; attempt <= DMG_CREATE_ATTEMPTS; attempt++)); do
        detach_dmg_volumes
        rm -f "$temporary"
        if hdiutil create -volname "Pi Star" -srcfolder "$stage" -ov \
            ${DMG_CREATE_FLAGS[@]+"${DMG_CREATE_FLAGS[@]}"} \
            -format UDZO "$temporary" >/dev/null; then
            mv -f "$temporary" "$destination"
            return 0
        fi
        echo "WARN: hdiutil create 第 $attempt/$DMG_CREATE_ATTEMPTS 次失败，${DMG_CREATE_DELAY}s 后重试" >&2
        sleep "$DMG_CREATE_DELAY"
    done
    rm -f "$temporary"
    detach_dmg_volumes
    return 1
}
