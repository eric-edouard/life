import XCTest

/// DN1: on iPhone Duo poses with a right vertical sidebar (`folded` and `open sideways`), Back and Close live on the
/// right sidebar (`minX > width * 0.7`), while `open upright` and standard iPhone keep top-bar navigation with zero
/// layout shifts.
@MainActor internal final class DN1DuoNavigationTests: FlowTest {
    private var outDir: URL? {
        guard let raw = ProcessInfo.processInfo.environment["LIFE_VISUAL_OUT"], !raw.isEmpty else { return nil }
        return URL(filePath: raw)
    }

    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    private func inEachPose(_ check: (_ pose: String, _ expectsRail: Bool) -> Void) {
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        let isDuo = Self.deviceHinge() != nil
        var poses: [(String, CGFloat, UIDeviceOrientation, Bool)] =
            isDuo ? [("folded", 0, .portrait, true)] : [("iphone", 0, .portrait, false)]
        if isDuo {
            poses += [
                ("open-sideways", .pi, .portrait, true),
                ("open-upright", .pi, .landscapeLeft, false),
            ]
        }
        for (pose, angle, orientation, expectsRail) in poses {
            if isDuo { Self.setHingeAngle(angle) }
            XCUIDevice.shared.orientation = orientation
            check(pose, expectsRail)
        }
    }

    private func snap(_ name: String) {
        Thread.sleep(forTimeInterval: 0.4)
        let image = XCUIScreen.main.screenshot()
        if let outDir {
            try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            try? image.pngRepresentation.write(to: outDir.appending(path: "\(name).png"))
        }
        let shot = XCTAttachment(screenshot: image)
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    private func assertBackLocation(_ button: XCUIElement, expectsRail: Bool, context: String) {
        let width = app.frame.width
        let frame = button.frame
        if expectsRail {
            XCTAssertGreaterThan(
                frame.minX, width * 0.70,
                "Expected Back on right sidebar (\(context)), got frame \(frame) in width \(width)")
        } else {
            XCTAssertLessThan(
                frame.maxX, width * 0.35,
                "Expected Back on top-left (\(context)), got frame \(frame) in width \(width)")
        }
    }

    private func assertCloseLocation(_ button: XCUIElement, expectsRail: Bool, context: String) {
        let width = app.frame.width
        let frame = button.frame
        XCTAssertGreaterThan(
            frame.minX, width * 0.70,
            "Expected Close on trailing edge / sidebar (\(context)), got frame \(frame) in width \(width)")
        if expectsRail {
            let inNavBar = app.navigationBars.buttons["Close"].firstMatch.exists
            let inRailToolbar = app.toolbars.buttons["Close"].firstMatch.exists
            XCTAssertTrue(
                inNavBar || inRailToolbar,
                "Expected Close inside native navigation bar or vertical rail (\(context)), not on-screen")
            let closeCount = app.buttons.matching(NSPredicate(format: "label == %@", "Close")).count
            XCTAssertEqual(
                closeCount, 1,
                "Expected single Close button on rail with no on-screen duplicate (\(context))")
        }
    }

    /// PluginChatPage: Back sits on the right sidebar in Duo folded/open-sideways, top-left on open-upright/iPhone,
    /// and leaving with messages prompts LeavePluginChat via both Back tap and interactive swipe-back.
    internal func testPluginChatBackAndLeaveInEachPose() {
        executionTimeAllowance = 300
        inEachPose { pose, expectsRail in
            // 1. Back button tap prompts LeavePluginChat, and Keep pops cleanly.
            app.terminate()
            app.launchArguments = ["-pluginChatDemo", "answer", "-appearance", "Dark", "-e2eKeepAnimations", "YES"]
            app.launch()

            let pill = app.buttons["plugin-chat-model-pill"].firstMatch
            appears(pill, "plugin chat model pill (\(pose))")
            let backButton = app.buttons["Back"].firstMatch
            appears(backButton, "plugin chat Back (\(pose))")
            assertBackLocation(backButton, expectsRail: expectsRail, context: "PluginChatPage \(pose)")
            snap("dn1-plugin-chat-\(pose)")

            backButton.tap()
            let leavePrompt = app.staticTexts["Delete this chat?"].firstMatch
            appears(leavePrompt, "LeavePluginChat after Back tap (\(pose))")
            snap("dn1-plugin-chat-leave-\(pose)")
            let keepButton = app.buttons["Keep"].firstMatch
            poll("Keep hittable (\(pose))") { keepButton.isHittable }
            keepButton.tap()
            appears(app.staticTexts["Left plugin chat"].firstMatch, "Popped after Keep (\(pose))")

            // 2. Interactive edge swipe-back with asksBeforeLeaving == true prompts LeavePluginChat without popping behind it.
            // Skip raw screen-coordinate swipe on `open-sideways` because `XCUIDevice.orientation == .portrait` keeps
            // `app.frame` in unrotated 669×951 coordinates while the unfolded UI is rotated 90° (`folded` covers the
            // on-rail swipe path; `open-upright` and `iphone` cover the off-rail swipe path).
            guard pose != "open-sideways" else { return }
            app.terminate()
            app.launchArguments = ["-pluginChatDemo", "answer", "-appearance", "Dark", "-e2eKeepAnimations", "YES"]
            app.launch()
            appears(pill, "plugin chat pill before swipe (\(pose))")
            let midY = app.frame.height * 0.5
            let origin = app.coordinate(withNormalizedOffset: .zero)
            let start = origin.withOffset(CGVector(dx: 14, dy: midY))
            let finish = origin.withOffset(CGVector(dx: max(220, app.frame.width * 0.45), dy: midY))
            start.press(forDuration: 0.05, thenDragTo: finish)
            appears(leavePrompt, "LeavePluginChat after swipe-back (\(pose))")
            poll("Keep hittable after swipe (\(pose))") { keepButton.isHittable }
            keepButton.tap()
            appears(app.staticTexts["Left plugin chat"].firstMatch, "Popped after swipe + Keep (\(pose))")
        }
    }

    /// SheetHeader modal sheet (UnlockSheet fittedSheet + PairPendantSheet): Close moves to right sidebar on Duo rail
    /// and dismisses cleanly; bottom composer stays intact.
    internal func testSheetHeaderCloseInEachPose() {
        executionTimeAllowance = 300
        inEachPose { pose, expectsRail in
            launch("UL1", extraArguments: ["-e2eFaceID", "YES", "-e2eMacLink", "YES", "-appearance", "Dark"])
            appears(field, "the thread (\(pose))")
            openCard()
            tap(AID.askAnswer(Self.ask, "unlock"))
            let password = app.secureTextFields["Your computer’s password"].firstMatch
            appears(password, "UnlockSheet password field (\(pose))")
            let closeButton = app.buttons["Close"].firstMatch
            appears(closeButton, "UnlockSheet Close (\(pose))")
            assertCloseLocation(closeButton, expectsRail: expectsRail, context: "UnlockSheet \(pose)")
            snap("dn1-unlock-sheet-\(pose)")
            closeButton.tap()
            vanishes(password, "UnlockSheet dismissed (\(pose))")
        }
    }

    /// OpenRouterModelPickerSheet: real NavigationStack push from list to detail gives native Back + Close on Duo rail.
    internal func testOpenRouterModelPickerPushAndBackInEachPose() {
        executionTimeAllowance = 300
        inEachPose { pose, expectsRail in
            app.terminate()
            app.launchArguments = ["-openRouterDemo", "list", "-catalogScheme", "dark"]
            app.launch()

            let title = app.staticTexts["Memory model"].firstMatch
            appears(title, "OpenRouter list title (\(pose))")
            let closeButton = app.buttons["Close"].firstMatch
            appears(closeButton, "OpenRouter list Close (\(pose))")
            assertCloseLocation(closeButton, expectsRail: expectsRail, context: "OpenRouter list \(pose)")
            snap("dn1-openrouter-list-\(pose)")

            let modelRow = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Claude Opus")).firstMatch
            appears(modelRow, "Claude Opus row (\(pose))")
            modelRow.tap()

            let detailHeading = app.staticTexts["Claude Opus 5.6"].firstMatch
            appears(detailHeading, "OpenRouter detail heading (\(pose))")
            let backButton = app.buttons["Back"].firstMatch
            appears(backButton, "OpenRouter detail Back (\(pose))")
            assertBackLocation(backButton, expectsRail: expectsRail, context: "OpenRouter detail \(pose)")
            snap("dn1-openrouter-detail-\(pose)")

            backButton.tap()
            appears(title, "Returned to OpenRouter list (\(pose))")
        }
    }

    /// ChatPage: shared customHeaderBackNavigation keeps Back on right sidebar on Duo rail and top-left off-rail.
    internal func testChatPageBackInEachPose() {
        executionTimeAllowance = 300
        let encodedBen =
            "chat:whatsapp|33600000001@s.whatsapp.net"
            .addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        inEachPose { pose, expectsRail in
            launch("MS3", open: "life://open?ref=\(encodedBen)", extraArguments: ["-appearance", "Dark"])
            appears(element(AID.chatPage), "ChatPage (\(pose))")
            let backButton = app.buttons["Back"].firstMatch
            appears(backButton, "ChatPage Back (\(pose))")
            assertBackLocation(backButton, expectsRail: expectsRail, context: "ChatPage \(pose)")
            snap("dn1-chat-page-\(pose)")
        }
    }

    /// OnboardingFlowView: stepping into a later setup page places Back on the right sidebar on Duo rail with no top
    /// shift off-rail.
    internal func testOnboardingBackInEachPose() {
        executionTimeAllowance = 300
        let setup = """
            {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],
             "hasNoPendant":true,"skippedAccesses":[],"page":"health",
             "laterPages":[]}
            """
        let record = setup.utf8.map { String(format: "%02x", $0) }.joined()
        inEachPose { pose, expectsRail in
            launch("S1", extraArguments: ["-onboarding", "<\(record)>", "-appearance", "Dark"])
            let notNow = app.buttons["Not now"].firstMatch
            appears(notNow, "Onboarding Not now button (\(pose))")
            notNow.tap()
            let backButton = app.buttons["Back"].firstMatch
            appears(backButton, "Onboarding Back (\(pose))")
            assertBackLocation(backButton, expectsRail: expectsRail, context: "Onboarding \(pose)")
            snap("dn1-onboarding-\(pose)")
        }
    }

    /// ComputerScreenPage: Close sits on the right vertical sidebar on Duo rail poses with no duplicate on-screen key,
    /// and stays top-right on open-upright and standard iPhone.
    internal func testComputerScreenCloseInEachPose() {
        executionTimeAllowance = 300
        inEachPose { pose, expectsRail in
            launch("SE1", open: "life://open?screen=settings", extraArguments: ["-appearance", "Dark"])
            appears(element(AID.settingsArea("computer")), "Settings home (\(pose))")
            let allSettings = element(AID.settingsAll)
            for _ in 0..<8 where !allSettings.exists || !allSettings.isHittable { app.swipeUp() }
            appears(allSettings, "All settings row (\(pose))")
            allSettings.tap()
            let seeComputer = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "See my computer"))
                .firstMatch
            for _ in 0..<15 where !seeComputer.exists || !seeComputer.isHittable { app.swipeUp() }
            appears(seeComputer, "See my computer row (\(pose))")
            seeComputer.tap()

            let closeButton = element(AID.computerScreenClose)
            appears(closeButton, "ComputerScreen Close (\(pose))")
            assertCloseLocation(closeButton, expectsRail: expectsRail, context: "ComputerScreenPage \(pose)")
            snap("dn1-computer-screen-\(pose)")
            closeButton.tap()
            vanishes(closeButton, "ComputerScreen dismissed (\(pose))")
        }
    }

    /// BrowserTurnPage: Close (and Back when history exists) sit on the right vertical sidebar on Duo rail poses while
    /// keeping the centered site pill intact, and stay top-bar on open-upright and standard iPhone.
    internal func testBrowserTurnCloseInEachPose() {
        executionTimeAllowance = 300
        let ref = "dec_00000000c0ec"
        inEachPose { pose, expectsRail in
            launch("BT1", extraArguments: ["-e2eFaceID", "YES", "-appearance", "Dark"])
            appears(field, "the thread (\(pose))")
            step(1)
            openCard(ref)
            let open = element(AID.browserTurnOpen(ref))
            appears(open, "Open checkout (\(pose))")
            open.tap()
            poll("checkout site (\(pose))") { element(AID.browserTurnSite).label == "shop.example" }

            let closeButton = element(AID.browserTurnClose)
            appears(closeButton, "BrowserTurn Close (\(pose))")
            assertCloseLocation(closeButton, expectsRail: expectsRail, context: "BrowserTurnPage \(pose)")
            snap("dn1-browser-turn-\(pose)")
            closeButton.tap()
            appears(open, "Returned to checkout card (\(pose))")
        }
    }
}
