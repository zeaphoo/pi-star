import type { AppVersions } from "./app-versions";

/**
 * The versions compiled into this bundle, used until `/api/health` answers.
 *
 * `VITE_APP_VERSION` is `ui/package.json`'s version and `VITE_PI_VERSION` the
 * `packaging/pi-runtime.json` pin, both injected by `vite.config.ts`. They are
 * constants of the build, so a dev server started before a version bump keeps
 * reporting the old numbers; that is why the panel prefers the server's own
 * answer (see `app-versions.ts`).
 */
export const BUILD_APP_VERSIONS: AppVersions = {
  appVersion: import.meta.env.VITE_APP_VERSION ?? "0.0.0",
  piVersion: import.meta.env.VITE_PI_VERSION ?? "0.0.0",
};
