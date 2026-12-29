import XCTest

/// AT1: End-to-end proof for after-a-tap (A1 + A2).
/// 1) Four-message draft turns bubbles solid one by one as each `confirmed` step streams in (fails if batched).
/// 2) Plain request keeps exact button frame and description-to-button gap across rest, "Still working", green, and
///    failed, and restores original option labels on failure without turning the tapped option into "Try again".
@MainActor internal final class AT1AfterTapTests: FlowTest {
    private static let localeArgs = ["-AppleLocale", "en_US", "-AppleLanguages", "(en)"]
    private static let plainRef = "dec_000000000091"
    private static let draftRef = "dec_000000000092"
    private func plainDescriptionElement() -> XCUIElement {
        let tv = app.textViews.matching(NSPredicate(format: "value CONTAINS %@", "Dr. Moreau")).firstMatch
        if tv.exists { return tv }
        let st = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Dr. Moreau")).firstMatch
        if st.exists { return st }
        return text("Move Thursday’s dentist")
    }
    private static let bubbles = [
        "Hey! It was so good to see you on Sunday.",
        "I’ll send the lake photos tonight.",
        "Are you free next Saturday for dinner?",
        "We could try the new place by the canal.",
    ]

    private var outDir: URL? {
        guard let raw = ProcessInfo.processInfo.environment["LIFE_VISUAL_OUT"], !raw.isEmpty else { return nil }
        return URL(filePath: raw)
    }

    private var shotPrefix: String {
        ProcessInfo.processInfo.environment["LIFE_VISUAL_PREFIX"] ?? "iphone"
    }

    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    private func sentBubble(_ index: Int) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Sent: \(Self.bubbles[index])"))
            .firstMatch
    }

    private func waitForThreadAndOpen(_ ref: String, label: String) {
        appears(field, "thread (\(label))")
        poll("thread read (\(label))") { self.calls().contains { $0["tool"] as? String == "read_life_conversation" } }
        appears(text("Move Thursday’s dentist"), "asks decoded (\(label))")
        openCard(ref)
    }

    /// Proves bubbles turn solid strictly one by one as each `confirmed` SSE progress event arrives.
    /// Fails if all four arrive in a single batch.
    internal func testFourMessagesTurnSolidOneByOne() throws {
        executionTimeAllowance = 120
        let extra = Self.localeArgs + ["-appearance", "Light", "-e2eKeepAnimations", "YES"]
        launch("AT1FourMessages", extraArguments: extra)
        waitForThreadAndOpen(Self.draftRef, label: "4msg")
        let send = element(AID.askAnswer(Self.draftRef, "send"))
        appears(send, "Send button on 4-message draft")
        for i in 0..<4 {
            XCTAssertFalse(sentBubble(i).exists, "bubble \(i + 1) must start dashed")
        }
        Thread.sleep(forTimeInterval: 0.6)
        send.tap()

        // 1 solid, 2..4 dashed
        appears(sentBubble(0), "bubble 1 confirmed", within: 15)
        XCTAssertFalse(sentBubble(1).exists, "bubble 2 must still be dashed when only bubble 1 is confirmed")
        XCTAssertFalse(sentBubble(2).exists, "bubble 3 must still be dashed when only bubble 1 is confirmed")
        XCTAssertFalse(sentBubble(3).exists, "bubble 4 must still be dashed when only bubble 1 is confirmed")

        // 2 solid, 3..4 dashed
        appears(sentBubble(1), "bubble 2 confirmed", within: 15)
        XCTAssertFalse(sentBubble(2).exists, "bubble 3 must still be dashed when only 2 are confirmed")
        XCTAssertFalse(sentBubble(3).exists, "bubble 4 must still be dashed when only 2 are confirmed")
        if let outDir {
            Thread.sleep(forTimeInterval: 0.4)
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            try saveShot("\(shotPrefix)-light-draft-4msg-2confirmed", into: outDir)
        }

        // 3 solid, 4 dashed
        appears(sentBubble(2), "bubble 3 confirmed", within: 15)
        XCTAssertFalse(sentBubble(3).exists, "bubble 4 must still be dashed when only 3 are confirmed")

        // All 4 solid and green check shows before page auto-returns
        appears(sentBubble(3), "bubble 4 confirmed", within: 15)
        XCTAssertTrue(send.exists, "Send pill stays in place as green check before auto-return")
        Thread.sleep(forTimeInterval: 1.5)
    }

    /// Finding 1 E2E: stop after 2, tap Send for the remainder — bubbles 1 & 2 never go back to dashed,
    /// bubbles 3 and 4 turn solid one by one, green check shows, and the page returns.
    internal func testStopAfterTwoThenSendRemainder() throws {
        executionTimeAllowance = 120
        let extra = Self.localeArgs + ["-appearance", "Light", "-e2eKeepAnimations", "YES"]
        launch("AT1Stopped", extraArguments: extra)
        waitForThreadAndOpen(Self.draftRef, label: "stop2-rem")
        let send = element(AID.askAnswer(Self.draftRef, "send"))
        appears(send, "Send button on 4-message draft")
        send.tap()

        // Stopped after 2: card transitions natively to remainder `dec_000000000093`,
        // bubbles 1 & 2 stay solid above 3 & 4 dashed, and remainder's Send returns.
        let remRef = "dec_000000000093"
        let remSend = element(AID.askAnswer(remRef, "send"))
        appears(element(AID.askFailure(remRef)), "Stopped after 2 reason", within: 10)
        XCTAssertTrue(sentBubble(0).exists && sentBubble(1).exists, "bubbles 1 & 2 stay solid after stop")
        XCTAssertFalse(sentBubble(2).exists || sentBubble(3).exists, "bubbles 3 & 4 stay dashed after stop")
        appears(remSend, "Send returned for remainder")
        if let outDir {
            Thread.sleep(forTimeInterval: 0.4)
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
            try saveShot("\(shotPrefix)-light-stopped-after-refresh", into: outDir)
        } else {
            Thread.sleep(forTimeInterval: 0.4)
        }

        // Tap Send for the remainder: bubbles 1 & 2 NEVER revert to dashed; 3 then 4 confirm one by one.
        remSend.tap()
        XCTAssertTrue(
            sentBubble(0).exists && sentBubble(1).exists, "bubbles 1 & 2 never revert to dashed on remainder tap")
        appears(sentBubble(2), "bubble 3 confirmed from remainder part 1 of 2", within: 15)
        XCTAssertTrue(sentBubble(0).exists && sentBubble(1).exists, "bubbles 1 & 2 remain solid when 3 confirms")
        XCTAssertFalse(sentBubble(3).exists, "bubble 4 still dashed while only 3 is confirmed")
        appears(sentBubble(3), "bubble 4 confirmed from remainder part 2 of 2", within: 15)
        // Page returns automatically after the 1 s green check.
        vanishes(remSend, "page auto-returns after remainder finishes", within: 10)
    }

    /// Measures button frame and description-to-button gap across rest, "Still working", green, and failed,
    /// and verifies original option labels return on failure without turning into "Try again".
    internal func testPlainRequestFrameAndGapStayConstantAcrossStates() throws {
        executionTimeAllowance = 120
        let extra = Self.localeArgs + ["-appearance", "Light"]
        launch("AT1Plain", extraArguments: extra)
        waitForThreadAndOpen(Self.plainRef, label: "plain")
        let confirm = element(AID.askAnswer(Self.plainRef, "confirm"))
        let desc = plainDescriptionElement()
        appears(confirm, "Confirm button")
        appears(desc, "Plain description")
        Thread.sleep(forTimeInterval: 0.3)

        let restFrame = confirm.frame
        let restGap = restFrame.minY - desc.frame.maxY
        XCTAssertGreaterThanOrEqual(restGap, 20, "Non-draft request keeps 24 pt breathing room above first answer")

        holdSlowAnswers()
        confirm.tap()
        appears(saying("Still working"), "Still working", within: 10)
        Thread.sleep(forTimeInterval: 0.2)
        let stillFrame = confirm.frame
        let stillGap = stillFrame.minY - desc.frame.maxY
        assertSameFrame(stillFrame, restFrame, "Still working keeps exact button frame")
        XCTAssertEqual(stillGap, restGap, accuracy: 1, "Still working keeps exact gap")

        letSlowAnswersLand()
        Thread.sleep(forTimeInterval: 0.35)
        let greenFrame = confirm.frame
        let greenGap = greenFrame.minY - desc.frame.maxY
        assertSameFrame(greenFrame, restFrame, "Green confirmed keeps exact button frame")
        XCTAssertEqual(greenGap, restGap, accuracy: 1, "Green confirmed keeps exact gap")

        // Failure case: tap "Keep Thursday", verify both original labels return and frame/gap stay identical.
        launch("AT1Plain", extraArguments: extra)
        waitForThreadAndOpen(Self.plainRef, label: "plain failed")
        let confirmFailed = element(AID.askAnswer(Self.plainRef, "confirm"))
        let declineFailed = element(AID.askAnswer(Self.plainRef, "decline"))
        let descFailed = plainDescriptionElement()
        appears(declineFailed, "Keep Thursday button")
        declineFailed.tap()
        appears(element(AID.askFailure(Self.plainRef)), "Failure line", within: 10)
        Thread.sleep(forTimeInterval: 0.3)

        XCTAssertEqual(declineFailed.label, "Keep Thursday", "Tapped plain option keeps its label, never Try again")
        XCTAssertEqual(confirmFailed.label, "Confirm Friday 14:30", "Other plain option stays unchanged")
        XCTAssertFalse(saying("Try again").exists, "No duplicate Try again button on plain card failure")
        let failedFrame = confirmFailed.frame
        let failedGap = failedFrame.minY - descFailed.frame.maxY
        assertSameFrame(failedFrame, restFrame, "Failed state keeps exact button frame")
        XCTAssertEqual(failedGap, restGap, accuracy: 1, "Failed state keeps exact gap")
    }

    /// Captures Light & Dark stills for iPhone or Duo when `LIFE_VISUAL_OUT` is set; skips in normal E2E runs.
    internal func testCaptureAfterTapPictures() throws {
        guard let outDir else { throw XCTSkip("Set LIFE_VISUAL_OUT to capture screenshots") }
        executionTimeAllowance = 600
        try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        if shotPrefix == "duo" {
            addTeardownBlock { @MainActor in
                XCUIDevice.shared.orientation = .portrait
                Self.setHingeAngle(0)
            }
            Self.setHingeAngle(.pi)
            XCUIDevice.shared.orientation = .landscapeLeft
            Thread.sleep(forTimeInterval: 0.6)
        }
        for appearance in ["Light", "Dark"] {
            let prefix = "\(shotPrefix)-\(appearance.lowercased())"
            let extra = Self.localeArgs + ["-appearance", appearance]

            // Plain: rest, still working, green
            launch("AT1Plain", extraArguments: extra)
            waitForThreadAndOpen(Self.plainRef, label: "\(prefix) plain")
            let confirm = element(AID.askAnswer(Self.plainRef, "confirm"))
            appears(confirm, "Confirm (\(prefix))")
            Thread.sleep(forTimeInterval: 0.3)
            try saveShot("\(prefix)-plain-rest", into: outDir)

            holdSlowAnswers()
            confirm.tap()
            appears(saying("Still working"), "Still working (\(prefix))", within: 10)
            Thread.sleep(forTimeInterval: 0.2)
            try saveShot("\(prefix)-plain-still-working", into: outDir)

            letSlowAnswersLand()
            Thread.sleep(forTimeInterval: 0.45)
            try saveShot("\(prefix)-plain-green", into: outDir)

            // Plain: failed (with "Keep Thursday" restored!)
            launch("AT1Plain", extraArguments: extra)
            waitForThreadAndOpen(Self.plainRef, label: "\(prefix) failed")
            let decline = element(AID.askAnswer(Self.plainRef, "decline"))
            appears(decline, "Keep Thursday (\(prefix))")
            decline.tap()
            appears(element(AID.askFailure(Self.plainRef)), "Failure (\(prefix))", within: 10)
            Thread.sleep(forTimeInterval: 0.3)
            try saveShot("\(prefix)-plain-failed", into: outDir)

            // 4 messages: at rest, then with exactly 2 confirmed
            launch("AT1FourMessages", extraArguments: extra)
            waitForThreadAndOpen(Self.draftRef, label: "\(prefix) 4msg")
            let send2 = element(AID.askAnswer(Self.draftRef, "send"))
            appears(send2, "Send (\(prefix))")
            Thread.sleep(forTimeInterval: 0.3)
            try saveShot("\(prefix)-draft-rest", into: outDir)
            send2.tap()
            if !sentBubble(0).waitForExistence(timeout: 6) {
                if !calls().contains(where: { $0["tool"] as? String == "answer_request_for_owner" }) {
                    element(AID.askAnswer(Self.draftRef, "send")).tap()
                }
            }
            appears(sentBubble(1), "2 of 4 confirmed (\(prefix))", within: 15)
            XCTAssertFalse(sentBubble(2).exists, "bubble 3 still dashed for 2-confirmed still")
            Thread.sleep(forTimeInterval: 0.4)
            try saveShot("\(prefix)-draft-4msg-2confirmed", into: outDir)

            // Stopped after 2 ("2 of 4 sent. Lena wrote since.")
            launch("AT1Stopped", extraArguments: extra)
            waitForThreadAndOpen(Self.draftRef, label: "\(prefix) stopped")
            let sendStop = element(AID.askAnswer(Self.draftRef, "send"))
            appears(sendStop, "Send stopped (\(prefix))")
            sendStop.tap()
            appears(element(AID.askFailure("dec_000000000093")), "Stopped line (\(prefix))", within: 10)
            Thread.sleep(forTimeInterval: 0.3)
            try saveShot("\(prefix)-draft-stopped-after-2", into: outDir)

            // May have gone after 2
            launch("AT1MayHaveGone", extraArguments: extra)
            waitForThreadAndOpen(Self.draftRef, label: "\(prefix) unsure")
            let sendUnsure = element(AID.askAnswer(Self.draftRef, "send"))
            appears(sendUnsure, "Send unsure (\(prefix))")
            sendUnsure.tap()
            appears(element(AID.askFailure(Self.draftRef)), "May have gone line (\(prefix))", within: 10)
            Thread.sleep(forTimeInterval: 0.3)
            try saveShot("\(prefix)-draft-may-have-gone", into: outDir)
        }
        // Finding 5: short "Yes" button at normal and largest text showing "Still working" uncrushed.
        if shotPrefix == "iphone" {
            for (tag, extraSize) in [
                ("normal", [String]()),
                (
                    "xxl",
                    ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityExtraExtraExtraLarge"]
                ),
            ] {
                launch("AT1Plain", extraArguments: Self.localeArgs + ["-appearance", "Light"] + extraSize)
                waitForThreadAndOpen("dec_000000000094", label: "yes-\(tag)")
                let yes = element(AID.askAnswer("dec_000000000094", "yes"))
                appears(yes, "Yes button (\(tag))")
                holdSlowAnswers()
                yes.tap()
                appears(saying("Still working"), "Still working on Yes (\(tag))", within: 10)
                Thread.sleep(forTimeInterval: 0.2)
                try saveShot("iphone-light-yes-still-working-\(tag)", into: outDir)
                letSlowAnswersLand()
            }
        }
    }

    /// Drawn-card test: a cancelled Face ID / owner check shows its reason on the card, sends nothing, and leaves the
    /// button working for the next tap.
    func testCancelledOwnerCheckShowsReasonAndButtonWorksAgain() throws {
        launch(
            "AT1Plain",
            extraArguments: Self.localeArgs + [
                "-appearance", "Light", "-e2eOwnerCheckFailOnce", "You cancelled. Nothing was sent.",
            ]
        )
        let ref = "dec_000000000095"
        waitForThreadAndOpen(ref, label: "confirm card")
        let confirm = element(AID.askAnswer(ref, "confirm"))
        let decline = element(AID.askAnswer(ref, "decline"))
        appears(confirm, "It's me button")
        appears(decline, "Not me button")

        // First tap: Face ID cancelled -> failure reason shows on card, button stays enabled, nothing sent.
        confirm.tap()
        let failure = element(AID.askFailure(ref))
        appears(failure, "Cancelled reason on card", within: 5)
        XCTAssertTrue(failure.label.contains("You cancelled"), "Expected 'You cancelled', got: \(failure.label)")
        XCTAssertTrue(confirm.exists && confirm.isEnabled, "Button must stay enabled after cancelled check")
        XCTAssertFalse(saying("Done").exists, "Nothing should have been sent on cancelled check")

        // Second tap: Face ID passes -> sends and settles to green Done.
        confirm.tap()
        appears(saying("Done"), "Green Done after retry", within: 8)
    }

    private func assertSameFrame(_ actual: CGRect, _ expected: CGRect, _ message: String) {
        XCTAssertEqual(actual.minX, expected.minX, accuracy: 1, "\(message) (minX)")
        XCTAssertEqual(actual.minY, expected.minY, accuracy: 1, "\(message) (minY)")
        XCTAssertEqual(actual.width, expected.width, accuracy: 1, "\(message) (width)")
        XCTAssertEqual(actual.height, expected.height, accuracy: 1, "\(message) (height)")
    }

    private func saveShot(_ name: String, into outDir: URL) throws {
        let data = XCUIScreen.main.screenshot().pngRepresentation
        try data.write(to: outDir.appending(path: "\(name).png"))
    }

    deinit { _ = () }
}
