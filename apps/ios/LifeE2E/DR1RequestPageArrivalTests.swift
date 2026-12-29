import XCTest

/// DR1: request page arrival (short and long outgoing drafts), `Draft ready` pill visibility, bottom gap above the
/// composer, keyboard focus, and rotation. Made-up people only.
@MainActor internal final class DR1RequestPageArrivalTests: FlowTest {
    private let shortRef = "dec_000000000051"
    private let longRef = "dec_000000000052"
    private var captureOnly: Bool { ProcessInfo.processInfo.environment["DR1_CAPTURE_ONLY"] == "1" }
    private var outDir: URL? {
        ProcessInfo.processInfo.environment["DR1_OUT_DIR"].map { URL(filePath: $0) }
    }

    private var isLight: Bool { ProcessInfo.processInfo.environment["DR1_APPEARANCE"] == "light" }
    private var launchExtraArgs: [String] {
        ["-e2eKeepAnimations", "YES", "-appearance", isLight ? "Light" : "Dark"]
    }

    override internal func tearDown() async throws {
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testShortAndLongRequestPageArrival() {
        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = isLight ? .light : .dark
        // 1. Short request: opens at top, stays at top after 2 s, no Draft ready pill, normal gap above composer.
        launch("DR1", open: "life://open?ref=\(shortRef)", extraArguments: launchExtraArgs)
        let shortTitle = text("Reply to Nora about firewood")
        appears(shortTitle, "short request title")
        let shortY0 = shortTitle.frame.minY
        saveShot("short-arrival-0s")
        Thread.sleep(forTimeInterval: 2.0)
        let shortY2 = shortTitle.frame.minY
        let shortPill = app.buttons["Draft ready"].exists
        let matterButtons = app.buttons.matching(NSPredicate(format: "label == %@", "Part of Plan autumn cabin trip"))
        let matterBtn = matterButtons.firstMatch
        let lastRow = element(AID.draftMore(shortRef))
        let composer = app.descendants(matching: .any).matching(
            NSPredicate(
                format:
                    "label CONTAINS 'Ask Life to change this draft' OR placeholderValue CONTAINS 'Ask Life to change this draft'"
            )
        ).firstMatch
        let shortGap = (lastRow.exists && composer.exists) ? (composer.frame.minY - lastRow.frame.maxY) : -1
        let lastRowMaxY: CGFloat = lastRow.exists ? lastRow.frame.maxY : -1
        let matterMinY: CGFloat = matterBtn.exists ? matterBtn.frame.minY : -1
        let composerMinY: CGFloat = composer.exists ? composer.frame.minY : -1
        print(
            "[DR1] SHORT y0=\(fmt(shortY0)) y2=\(fmt(shortY2)) delta=\(fmt(shortY2 - shortY0)) pill=\(shortPill) matterCount=\(matterButtons.count) matterMinY=\(fmt(matterMinY)) lastRowMaxY=\(fmt(lastRowMaxY)) composerMinY=\(fmt(composerMinY)) gap=\(fmt(shortGap))"
        )
        saveShot("short-arrival-2s")
        if !captureOnly {
            XCTAssertEqual(shortY2, shortY0, accuracy: 2, "short request must not auto-scroll after 2 s")
            XCTAssertFalse(shortPill, "Draft ready pill must not show when draft is on screen")
            XCTAssertEqual(matterButtons.count, 1, "matter line appears exactly once")
            XCTAssertGreaterThanOrEqual(matterBtn.frame.height, 43.5, "matter line keeps 44 pt tap area")
            XCTAssertGreaterThan(matterBtn.frame.midY, shortTitle.frame.maxY, "matter line sits under title")
            XCTAssertLessThanOrEqual(
                matterBtn.frame.midY - shortTitle.frame.maxY, 36, "matter line is directly under title")
        }

        // Tap matter line -> opens the matter page, then come back.
        if !captureOnly, matterBtn.exists {
            matterBtn.tap()
            let matterHeading = text("Plan autumn cabin trip")
            appears(matterHeading, "matter page opened from matter line")
            let back = app.buttons["Back"].firstMatch
            if back.waitForExistence(timeout: 3) { back.tap() } else { app.navigationBars.buttons.firstMatch.tap() }
            appears(shortTitle, "returned to request page from matter")
        }

        // Keyboard up in composer
        if !captureOnly {
            XCTAssertTrue(composer.exists, "composer must exist on short request")
        }
        if composer.exists {
            composer.tap()
            Thread.sleep(forTimeInterval: 0.8)
            let kbUp = app.keyboards.firstMatch.exists
            print("[DR1] KEYBOARD up=\(kbUp) composerMinY=\(fmt(composer.frame.minY))")
            saveShot("short-keyboard")
            if !captureOnly { XCTAssertTrue(kbUp, "keyboard opens for composer") }
            app.swipeDown()
            Thread.sleep(forTimeInterval: 0.5)
        }

        // Rotation to landscape and back to portrait
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 1.0)
        saveShot("short-landscape")
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 1.0)
        let shortAfterRotate = shortTitle.frame.minY
        print("[DR1] ROTATE portraitY=\(fmt(shortAfterRotate))")
        saveShot("short-after-rotate")
        if !captureOnly {
            XCTAssertEqual(shortAfterRotate, shortY0, accuracy: 2, "rotation returns to the same scroll place")
        }

        app.terminate()

        // 2. Long request: opens at top, stays at top after 2 s (no auto-reveal), pill appears when draft is below fold,
        //    goes as soon as draft's first line enters view, and tapping pill jumps to draft.
        launch("DR1", open: "life://open?ref=\(longRef)", extraArguments: launchExtraArgs)
        let longTitle = text("Reply to Sam about the ferry")
        appears(longTitle, "long request title")
        let longY0 = longTitle.frame.minY
        saveShot("long-arrival-0s")
        Thread.sleep(forTimeInterval: 2.0)
        let longY2 = longTitle.frame.minY
        let pill = app.buttons["Draft ready"]
        let longPillOnArrival = pill.exists
        print(
            "[DR1] LONG y0=\(fmt(longY0)) y2=\(fmt(longY2)) delta=\(fmt(longY2 - longY0)) pillOnArrival=\(longPillOnArrival)"
        )
        saveShot("long-arrival-2s")
        if !captureOnly {
            XCTAssertEqual(longY2, longY0, accuracy: 2, "long request must stay at top (no auto-reveal)")
            XCTAssertTrue(longPillOnArrival, "Draft ready pill shows when draft is below the fold")
        }

        // Landscape two-pane check on long request, then back to portrait before tapping pill
        XCUIDevice.shared.orientation = .landscapeLeft
        Thread.sleep(forTimeInterval: 1.0)
        saveShot("long-landscape")
        XCUIDevice.shared.orientation = .portrait
        Thread.sleep(forTimeInterval: 1.0)

        // Tap pill -> jumps to draft and pill disappears
        if !captureOnly {
            XCTAssertTrue(pill.exists && pill.isHittable, "Draft ready pill must exist and be hittable")
        }
        if pill.exists && pill.isHittable {
            pill.tap()
            Thread.sleep(forTimeInterval: 1.0)
            let draftLine = text("Hi Sam, let's take the 14:30 ferry from the north pier so we arrive in daylight.")
            let pillAfterTap = pill.exists
            print(
                "[DR1] PILL_TAP draftVisible=\(draftLine.exists && draftLine.isHittable) pillAfterTap=\(pillAfterTap)")
            saveShot("long-after-pill-tap")
            if !captureOnly {
                XCTAssertTrue(draftLine.exists, "tapping pill brings draft into view")
                XCTAssertFalse(pillAfterTap, "pill disappears once draft is in view")
            }
        }

        // Scroll to bottom and measure gap on long request
        app.swipeUp()
        Thread.sleep(forTimeInterval: 0.6)
        app.swipeUp()
        Thread.sleep(forTimeInterval: 0.8)
        let longLastRow = element(AID.draftMore(longRef))
        let longComposer = app.descendants(matching: .any).matching(
            NSPredicate(
                format:
                    "label CONTAINS 'Ask Life to change this draft' OR placeholderValue CONTAINS 'Ask Life to change this draft'"
            )
        ).firstMatch
        let longGap =
            (longLastRow.exists && longComposer.exists) ? (longComposer.frame.minY - longLastRow.frame.maxY) : -1
        let longLastRowMaxY: CGFloat = longLastRow.exists ? longLastRow.frame.maxY : -1
        let longComposerMinY: CGFloat = longComposer.exists ? longComposer.frame.minY : -1
        let pillAtBottom = pill.exists
        print(
            "[DR1] LONG_BOTTOM lastRowMaxY=\(fmt(longLastRowMaxY)) composerMinY=\(fmt(longComposerMinY)) gap=\(fmt(longGap)) pillAtBottom=\(pillAtBottom)"
        )
        saveShot("long-bottom")
        if !captureOnly {
            XCTAssertFalse(pillAtBottom, "Draft ready pill must not show at bottom when draft is visible")
            XCTAssertGreaterThan(longGap, 16, "long request last row stays clear above composer")
            // Resting gap from `draft.more` to composer is 73.0 pt on both origin/main (#6486) and here.
            XCTAssertLessThanOrEqual(longGap, 80, "long request last row ends at normal distance above composer")
        }
    }

    private func fmt(_ value: CGFloat) -> String { String(format: "%.1f", Double(value)) }

    private func saveShot(_ name: String) {
        let shot = app.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        (attachment.name, attachment.lifetime) = (name, .keepAlways)
        add(attachment)
        if let outDir {
            try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: outDir.appending(path: "\(name).png"))
        }
    }

    deinit { _ = () }
}
