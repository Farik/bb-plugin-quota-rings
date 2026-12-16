// bb-plugin-quota-rings — frontend: the quota rings overlay above the sidebar footer,
// plus the plugin settings page. React and @get-bb/plugin-sdk/app come from BB at load time.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { QuotaRingsOverlay } from "./src/ui/QuotaRingsOverlay.tsx";
import { QuotaRingsSettings } from "./src/ui/SettingsSection.tsx";

export default definePluginApp((app) => {
  // The only surface for the rings: an app-wide overlay positioned above the sidebar
  // footer. BB markup is read, never changed.
  app.slots.experimental_appOverlay({ id: "quota-rings", component: QuotaRingsOverlay });
  // The plugin settings page (Settings → Plugins → Quota Rings).
  app.slots.settingsSection({
    id: "quota-rings",
    title: "Quota rings settings",
    description: "Indicator appearance, provider icons, and the list of indicators with their on/off switches.",
    component: QuotaRingsSettings,
  });
});
