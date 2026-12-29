import XCTest

/// Deterministic visual baseline capture for pixel regression checks (`scripts/e2e/ios-visual-diff.ts`).
/// Skips immediately unless `LIFE_VISUAL_OUT` is set, so normal `e2e:phone` runs stay fast.
@MainActor internal final class VisualBaselineTests: FlowTest {
    private static let localeArgs = ["-AppleLocale", "en_US", "-AppleLanguages", "(en)"]
    private static let catalogRoutes = [
        "values", "blocks", "items", "thread", "asks", "messaging", "settings", "settings-pictures",
    ]
    /// The Settings pages that hold or lead to a named place or "Changed by you", by their link names.
    private static let settingsPages =
        ["pendant", "phone", "computer", "interruptions", "automation", "ai-usage", "privacy"]
        .flatMap { [$0, "\($0)/more", "\($0)/defaults"] } + ["security", "security/defaults"]
    private static let duoSettingsPages = ["computer", "computer/more", "privacy"]
    private static let benChatRef = "chat:whatsapp|33600000001@s.whatsapp.net"

    private var outDir: URL? {
        guard let raw = ProcessInfo.processInfo.environment["LIFE_VISUAL_OUT"], !raw.isEmpty else { return nil }
        return URL(filePath: raw)
    }

    private var mode: String { ProcessInfo.processInfo.environment["LIFE_VISUAL_MODE"] ?? "full" }
    private var only: String { ProcessInfo.processInfo.environment["LIFE_VISUAL_ONLY"] ?? "" }

    /// Xcode 27.3 adds `XCUIDevice.hinge` (`XCUIHinge`); Xcode 27.2 lacks it, so look it up dynamically.
    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    internal func testCaptureVisualBaseline() throws {
        guard let outDir else { throw XCTSkip("Set LIFE_VISUAL_OUT to capture visual baseline screenshots") }
        executionTimeAllowance = 1800
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)

        if mode == "duo" {
            try captureDuoPoses(into: outDir)
            return
        }
        if only.isEmpty || only == "catalog" {
            try captureCatalog(into: outDir)
        }
        if only.isEmpty || only == "flows" {
            try captureFlows(into: outDir)
        }
    }

    private func captureCatalog(into outDir: URL) throws {
        for scheme in ["light", "dark"] {
            for route in Self.catalogRoutes {
                app.terminate()
                app.launchArguments = ["-catalog", route, "-catalogScheme", scheme] + Self.localeArgs
                app.launchEnvironment["TZ"] = "UTC"
                app.launch()
                appears(app.scrollViews.firstMatch, "catalog \(route) \(scheme)", within: 15)
                Thread.sleep(forTimeInterval: 0.4)
                try saveShot("catalog-\(route)-\(scheme)", into: outDir)
            }
        }
    }

    private func captureFlows(into outDir: URL) throws {
        let localeAndDark = Self.localeArgs + ["-appearance", "Dark"]

        // Thread
        launch("OP1", extraArguments: localeAndDark)
        appears(field, "the thread")
        poll("thread read") { self.calls().contains { $0["tool"] as? String == "read_life_conversation" } }
        poll("tab badge read") { self.calls().contains { $0["tool"] as? String == "read_chat_list" } }
        try settleAndSave("flow-thread", into: outDir)

        // Request card
        launch("MS3", extraArguments: localeAndDark)
        appears(field, "the thread for request")
        openCard("dec_000000000019")
        appears(back, "request card back")
        appears(app.buttons["Ben, WhatsApp, 9 Dec"], "request card quote")
        try settleAndSave("flow-request", into: outDir)

        // Chat list
        launch("MS3", extraArguments: localeAndDark)
        appears(field, "the thread for chat list")
        tap(AID.messagingTab)
        appears(element(AID.messagingList), "the chat list")
        appears(app.staticTexts["Dinner club"], "group chat row")
        try settleAndSave("flow-chat-list", into: outDir)

        // Chat page
        let encodedBen = Self.benChatRef.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        launch("MS3", open: "life://open?ref=\(encodedBen)", extraArguments: localeAndDark)
        appears(element(AID.chatPage), "the chat page")
        poll("chat read") { self.calls().contains { $0["tool"] as? String == "read_messaging_chat_page" } }
        poll("chat photo") { self.calls().contains { $0["chatFile"] != nil } }
        try settleAndSave("flow-chat", into: outDir)

        // Search (empty + results)
        try captureSearch(into: outDir, extra: localeAndDark)

        // Settings home + Automation
        launch("SE1", open: "life://open?screen=settings", extraArguments: localeAndDark)
        appears(element(AID.settingsArea("automation")), "settings home")
        try settleAndSave("flow-settings-home", into: outDir)
        tap(AID.settingsArea("automation"))
        appears(element(AID.settingsMore("automation")), "automation settings")
        try settleAndSave("flow-settings-automation", into: outDir)

        // Settings: Computer / connection
        launch("SE2", open: "life://open?screen=settings/connector.origin", extraArguments: localeAndDark)
        appears(element(AID.settingsRow("connector.origin")), "computer settings")
        try settleAndSave("flow-settings-computer", into: outDir)

        // Settings: Privacy
        launch("PR1", open: "life://open?screen=settings/privacy", extraArguments: localeAndDark)
        appears(text("Memory stored here"), "privacy settings")
        try settleAndSave("flow-settings-privacy", into: outDir)

        try captureSettingsPages(Self.settingsPages, prefix: "flow", into: outDir, extra: localeAndDark)

        // Onboarding pairing
        launch("S1", paired: nil, open: Self.link("a", code: "ABC234"), extraArguments: localeAndDark)
        appears(element(AID.pairConfirm), "onboarding pairing")
        try settleAndSave("flow-onboarding-pairing", into: outDir)
    }

    /// Each page at its top and at its foot, with developer mode on so Connection and setup draws every tile.
    private func captureSettingsPages(_ pages: [String], prefix: String, into outDir: URL, extra: [String]) throws {
        for page in pages {
            let name = "\(prefix)-settings-page-\(page.replacingOccurrences(of: "/", with: "-"))"
            launch(
                "VB1SettingsPages", open: "life://open?screen=settings/\(page)",
                extraArguments: extra + ["-settings.developer.shown", "YES"])
            poll("settings read (\(page))") { self.calls().contains { $0["tool"] as? String == "read_settings" } }
            appears(app.scrollViews.firstMatch, "settings page \(page)")
            Thread.sleep(forTimeInterval: 1)
            try settleAndSave("\(name)-top", into: outDir)
            for _ in 0..<4 { app.swipeUp(velocity: .fast) }
            Thread.sleep(forTimeInterval: 1)
            try settleAndSave("\(name)-foot", into: outDir)
        }
    }

    private func captureSearch(into outDir: URL, extra: [String]) throws {
        launch("SR1", extraArguments: extra)
        let searchTab = app.buttons.matching(identifier: AID.searchTab).firstMatch
        appears(searchTab, "the Search tab")
        searchTab.tap()
        let searchField = app.textFields["Search your life"].firstMatch
        appears(searchField, "the search field")
        try settleAndSave("flow-search-empty", into: outDir)

        searchField.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        for letter in "lease" { searchField.typeText(String(letter)) }
        poll("search text") { searchField.value as? String == "lease" }
        appears(text("Renew the flat’s lease"), "search matter result")
        app.keyboards.buttons["search"].firstMatch.tap()
        vanishes(app.keyboards.firstMatch, "keyboard dismissed")
        try settleAndSave("flow-search-results", into: outDir)
    }

    private func captureDuoPoses(into outDir: URL) throws {
        let localeAndDark = Self.localeArgs + ["-appearance", "Dark"]
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        var poses: [(String, CGFloat, UIDeviceOrientation)] = [("folded", 0, .portrait)]
        let hasHinge = Self.deviceHinge() != nil
        if hasHinge {
            poses += [("open-sideways", .pi, .portrait), ("open-upright", .pi, .landscapeLeft)]
        }
        let meta = #"{"hasHinge":\#(hasHinge),"poses":[\#(poses.map { "\"\($0.0)\"" }.joined(separator: ","))]}"#
        try Data(meta.utf8).write(to: outDir.appending(path: "duo-meta.json"))

        for (pose, angle, orientation) in poses {
            Self.setHingeAngle(angle)
            XCUIDevice.shared.orientation = orientation
            Thread.sleep(forTimeInterval: 0.5)

            launch("OP1", extraArguments: localeAndDark)
            appears(field, "thread (\(pose))")
            poll("thread read (\(pose))") {
                self.calls().contains { $0["tool"] as? String == "read_life_conversation" }
            }
            poll("tab badge read (\(pose))") { self.calls().contains { $0["tool"] as? String == "read_chat_list" } }
            try settleAndSave("duo-\(pose)-thread", into: outDir)

            launch("MS3", extraArguments: localeAndDark)
            appears(field, "thread for chat list (\(pose))")
            tap(AID.messagingTab)
            appears(element(AID.messagingList), "chat list (\(pose))")
            appears(app.staticTexts["Dinner club"], "group chat row (\(pose))")
            Thread.sleep(forTimeInterval: 0.5)
            try settleAndSave("duo-\(pose)-chat-list", into: outDir)

            launch("SE1", open: "life://open?screen=settings", extraArguments: localeAndDark)
            appears(element(AID.settingsArea("automation")), "settings (\(pose))")
            try settleAndSave("duo-\(pose)-settings-home", into: outDir)
            try captureSettingsPages(Self.duoSettingsPages, prefix: "duo-\(pose)", into: outDir, extra: localeAndDark)
        }
    }

    private func settleAndSave(_ name: String, into outDir: URL) throws {
        Thread.sleep(forTimeInterval: 0.5)
        try saveShot(name, into: outDir)
    }

    private func saveShot(_ name: String, into outDir: URL) throws {
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try data.write(to: outDir.appending(path: "\(name).png"))
    }
}
