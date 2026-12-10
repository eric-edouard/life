# The README's phone screens

How-to: shoot the iPhone app's screens for the README again, after the app changes. Every screen is the Debug app over
made-up data: the end-to-end tests' fake Life (`apps/voice/apps/ios/Life/E2E/E2ELife.swift`), never a real memory.

1. Build the Debug app for a simulator (`apps/voice/apps/ios/AGENTS.md`, "Run in the simulator") and install it.
2. Set the status bar: `xcrun simctl status_bar <udid> override --time 9:41 --batteryState charged --batteryLevel 100`.
3. Open the app with a scenario here (`home.json`, `captured.json`, `answer.json`), from the repository's root:
   `-e2eScenario assets/readme/shots/<scenario>.json -e2eFixtures . -e2eDir <empty folder> -e2eClock 2026-11-26T10:00:00Z -e2ePaired a -e2eReset YES`.
4. For `captured` and `answer`, type the question into Ask Life and send it; the scenario's `text` comes back as the
   answer. `captured`: "What did Leo and I decide about Lisbon?"; `answer`: "Has my week been aligned with my goals?".
5. Shoot each screen in light and dark at 3x, crop the top 330 px (the status bar and the Debug gallery button) and
   scale to 804 px wide: `<name>-light.png`, `<name>-dark.png` here.
6. Run `bun scripts/gen/readme-images.ts`: it draws `assets/readme/diagrams.html`, which frames these screens.
