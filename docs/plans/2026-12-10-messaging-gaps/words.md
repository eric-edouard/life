# Messaging gap words

Gemini fills new UI words in the following batches.

- `LifeUI/MessageTranslation.swift`: attribution under an automatic translation; placeholder `TODO: Translated from <language>`. Tap toggles original and translated text. Gemini must finalize it.
  Final: `Translated from <language> · Show original` (when showing original: `Original · Show translation`)

- `scripts/app.ts`: Apple Automation usage description; placeholder `TODO: Life controls Messages when you send or check iMessage, and keeps the apps it archives open.`
  Final: `Life uses Messages to send iMessages when you ask, and keeps the apps you archive open.`
- `LifeApp/MessagesAutomationTile.swift`: missing/refused grant state; placeholder `TODO: Accessibility: <status>. Automation for Messages: <status>.`
  Final: `Accessibility: <status> · Automation for Messages: <status>` (map statuses: `done` to `On`, `missing` to `Not set`, `refused` to `Off`)
- `LifeApp/MessagesAutomationTile.swift`: after Automation is requested; placeholder `TODO: Allow Life to control Messages under Automation, then check again.`
  Final: `Allow Life to use Messages when asked, or switch it on under Automation, then check again.`
- `host/mac-access.ts`: access card after either grant is requested; placeholder `TODO: Allow Life under <permission> on your Mac, then tap again`.
  Final: `Allow Life under <permission> on your Mac, then tap again.`

- `Life/DesignSystem/Catalog/Catalog.swift`: gallery example for the shared settings note; placeholder `TODO: settings note sample`.
  Final: `Changes apply to new messages only.`
