import { Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { I18nProvider } from "@/hooks/useI18n";
import { ContextMenuProvider } from "@/hooks/ContextMenuProvider.jsx";
import { ShortcutProvider } from "@/hooks/ShortcutProvider";

export default function Home() {
  return (
    <Suspense>
      <I18nProvider waitForLocale>
        <ShortcutProvider>
          <ContextMenuProvider>
            <AppShell />
          </ContextMenuProvider>
        </ShortcutProvider>
      </I18nProvider>
    </Suspense>
  );
}
