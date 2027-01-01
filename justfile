# The commands this repository runs day to day. Pi Star's terminal finds them
# in this file; so does anyone new to the checkout (`just --list`).

# List the recipes
default:
    @just --list

# Vite dev server on 30152, proxying the API to 30151
ui-dev:
    cd ui && npm run dev

# Build the UI bundle
ui-build:
    cd ui && npm run build

# Typecheck the UI
ui-typecheck:
    cd ui && npm run typecheck

# Run the UI unit tests
ui-test:
    cd ui && npm test

# Build the Electron desktop shell (deb + AppImage on Linux)
electron-package:
    ./scripts/package-electron.sh

# Run the Electron shell against the repo's pi-star build
electron-dev:
    cd electron && npm start

# Offline Rust tests for the core crate
core-test:
    cargo test --offline -p pi-star-core

# Offline Rust tests for the server crate
server-test:
    cargo test --offline -p pi-star

# Terminal browser suite (needs a built binary and UI)
terminal-e2e:
    cd ui && npm run test:terminal

# Tauri desktop shell
desktop-dev:
    cd app && cargo tauri dev
