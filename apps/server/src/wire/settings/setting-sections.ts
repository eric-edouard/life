// The Settings screen's sections: what a setting row and a Mac step each sit under. Pure, imports nothing.

/** The Settings screen's sections, in its order. */
export const SETTING_SECTIONS = [
  { id: "general", title: "General" },
  { id: "notifications", title: "Notifications" },
  { id: "messaging", title: "Messaging" },
  { id: "appearance", title: "Appearance" },
  { id: "todosAndCalendar", title: "To-dos and calendar" },
  { id: "payments", title: "Payments" },
  { id: "pendant", title: "Pendant and voice" },
  { id: "sources", title: "Your data" },
  { id: "ai", title: "AI" },
  { id: "agents", title: "Agents" },
  { id: "profile", title: "Profile" },
  { id: "devicesAndPairing", title: "Devices and pairing" },
  { id: "host", title: "Your Mac" },
  { id: "plugins", title: "Plugins" },
  { id: "developer", title: "Developer tools" },
] as const;
export type SettingSection = (typeof SETTING_SECTIONS)[number]["id"];
