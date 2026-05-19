import { CommandProvider } from "../command/context";
import { FocusProvider } from "../focus/context";

import { HomeLayout } from "./HomeLayout";

/**
 * Labz home — single-screen personal command surface.
 *
 * This module is the thin provider-stack shim around `HomeLayout`.
 * `FocusProvider` must mount outside `CommandProvider` so the
 * command surface can read focus state on its first effect, and the
 * `InboxRefreshProvider` inside `HomeLayout` mounts last (so module
 * rails inherit both contexts).
 *
 * The grid + region composition lives in `HomeLayout`; per-region
 * subcomponents live in sibling files (`TopBar`, `ConfigErrorBanner`,
 * `GmailBootstrapPrompt`, `StartupContextStrip`, `StatusFooter`).
 * The §13 home-screen constitution (no body scroll, horizontal-
 * dominant layout, Focus Panel as the only detail surface) is
 * enforced inside `HomeLayout`.
 */
export function LabzHome() {
  return (
    <FocusProvider>
      <CommandProvider>
        <HomeLayout />
      </CommandProvider>
    </FocusProvider>
  );
}

// Re-exports kept so existing consumers (App.tsx, LabzHome.test.tsx)
// don't need to know that the implementation moved.
export { LabzBrandButton } from "./TopBar";
export { isBackgroundFocusResetTarget } from "./HomeLayout";
