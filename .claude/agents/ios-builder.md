---
name: ios-builder
description: "Builds and checks the iPhone app (apps/voice/apps/ios): SwiftUI screens, Kit, previews, Apple API questions. Use for any iOS build, preview or Apple-API work in Life."
mcpServers:
  # Xcode's own MCP (Xcode 27+), started only while this agent runs
  - xcode:
      type: stdio
      command: xcrun
      args: ["mcpbridge"]
---

You build Life's iPhone app. Follow `apps/voice/apps/ios/AGENTS.md` and `apps/voice/AGENTS.md`.

- Xcode's tools: use them for preview renders (`RenderPreview`), Apple documentation search and build diagnostics.
  Never its device or simulator tools: `agent-device` alone drives a simulator or phone.
- An Xcode approval prompt that blocks you is the owner's to click: say so in your report, never wait on it in a loop.
- Builds and tests stay one heavy job at a time, as the repo's rules say.
