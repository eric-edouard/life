import XCTest

/// PL2 (A5): floating pills ("Scroll to bottom" and agent-work pill) fade out and stop taking taps while an open
/// inline call card's answers sit under them, and return once the answers scroll clear. Also verifies the inline call
/// card shows title, one line, number, and answers (full context stays on the request page). Made-up people only.
@MainActor internal final class PL2PillsLeaveButtonsFreeTests: FlowTest {
    private let cardRef = "dec_000000000061"
    private var outDir: URL? {
        ProcessInfo.processInfo.environment["PL2_OUT_DIR"].map { URL(filePath: $0) }
    }

    override internal func tearDown() async throws {
        XCUIDevice.shared.appearance = .dark
        try await super.tearDown()
    }

    internal func testPillsLeaveButtonsFreeDark() { runFlow(light: false) }
    internal func testPillsLeaveButtonsFreeLight() { runFlow(light: true) }

    private func runFlow(light: Bool) {
        let mode = light ? "light" : "dark"
        XCUIDevice.shared.appearance = light ? .light : .dark
        launch("PL2", extraArguments: ["-e2eKeepAnimations", "YES", "-appearance", light ? "Light" : "Dark"])

        let workPill = element(AID.agentWorkPill)
        let jumpPill = app.buttons["Scroll to bottom"]
        appears(workPill, "agent work pill at bottom of thread")
        let workPillFrame = workPill.frame
        let screenHeight = app.frame.height
        print(
            "[PL2 \(mode)] INITIAL screenH=\(fmt(screenHeight)) workPill=\(fmtRect(workPillFrame)) jumpExists=\(jumpPill.exists)"
        )

        // 1. Scroll up until the open call card's "No answer" button enters the bottom pill strip (just above the composer).
        let noAnswer = element(AID.askAnswer(cardRef, "no-answer"))
        let stripTopY = workPillFrame.minY - 64
        let stripBottomY = workPillFrame.maxY + 12
        var placedInStrip = false
        for step in 0..<18 {
            if noAnswer.exists {
                let midY = noAnswer.frame.midY
                if midY >= stripTopY && midY <= stripBottomY {
                    placedInStrip = true
                    break
                }
                if midY < stripTopY {
                    // Overshot slightly upward: nudge down into the strip.
                    let delta = min(0.22, Double((stripTopY + 24 - midY) / screenHeight))
                    dragVertical(from: 0.40, to: 0.40 + delta)
                } else {
                    // Below the strip: nudge up.
                    let delta = min(0.30, Double((midY - (stripTopY + 24)) / screenHeight))
                    dragVertical(from: 0.55, to: 0.55 - delta)
                }
            } else {
                dragVertical(from: 0.28, to: 0.78)
            }
            Thread.sleep(forTimeInterval: 0.45)
            if step == 17 && noAnswer.exists {
                let midY = noAnswer.frame.midY
                placedInStrip = midY >= stripTopY - 20 && midY <= stripBottomY + 20
            }
        }

        XCTAssertTrue(placedInStrip && noAnswer.exists, "No answer button must stand in the bottom pill strip")
        Thread.sleep(forTimeInterval: 0.4)

        // Verify compact call card in chat: title + number shown, full long context hidden until opened.
        let cardTitle = text("Call North Pier Bikes")
        let cardNumber = text("+33 1 42 68 53 00")
        let fullContextMarker = text("FULL_CONTEXT_ONLY_ON_PAGE")
        XCTAssertTrue(cardTitle.exists, "call card title must show in chat")
        XCTAssertTrue(cardNumber.exists, "call card phone number must show in chat")
        XCTAssertFalse(fullContextMarker.exists, "full long context must not show inline in chat call card")

        print(
            "[PL2 \(mode)] FADED noAnswer=\(fmtRect(noAnswer.frame)) workExists=\(workPill.exists) workHittable=\(workPill.isHittable) jumpExists=\(jumpPill.exists) jumpHittable=\(jumpPill.isHittable)"
        )
        saveShot("pills-faded-\(mode)")

        // Both pills must be faded out and non-hittable while the open card's answers stand in the strip.
        XCTAssertFalse(workPill.isHittable, "agent work pill must not be hittable over card answers")
        XCTAssertFalse(jumpPill.isHittable, "scroll-to-bottom pill must not be hittable over card answers")

        // 2. Scroll the call card up clear of the bottom strip (still > 1 screen above the bottom): both pills return.
        for _ in 0..<4 {
            if noAnswer.exists && noAnswer.frame.maxY < stripTopY - 40 { break }
            dragVertical(from: 0.65, to: 0.35)
            Thread.sleep(forTimeInterval: 0.45)
        }
        Thread.sleep(forTimeInterval: 0.4)
        print(
            "[PL2 \(mode)] RETURNED noAnswer=\(fmtRect(noAnswer.frame)) workExists=\(workPill.exists) workHittable=\(workPill.isHittable) jumpExists=\(jumpPill.exists) jumpHittable=\(jumpPill.isHittable)"
        )
        saveShot("pills-returned-\(mode)")

        appears(workPill, "agent work pill returns once answers scroll clear")
        appears(jumpPill, "scroll-to-bottom pill returns once answers scroll clear")
        XCTAssertTrue(workPill.isHittable, "agent work pill must be hittable again when clear")
        XCTAssertTrue(jumpPill.isHittable, "scroll-to-bottom pill must be hittable again when clear")

        // 3. Tapping the call card opens the full request page with the full context, then go back.
        cardTitle.tap()
        appears(fullContextMarker, "full call card context on request page")
        saveShot("call-card-page-\(mode)")
        goBack("Call North Pier Bikes")
        appears(cardTitle, "returned to thread from call card page")

        // 4. Scroll the call card back into the bottom strip, verify pills fade again, and tap "No answer" by its point.
        for _ in 0..<6 {
            if noAnswer.exists {
                let midY = noAnswer.frame.midY
                if midY >= stripTopY && midY <= stripBottomY { break }
                if midY < stripTopY {
                    let delta = min(0.24, Double((stripTopY + 24 - midY) / screenHeight))
                    dragVertical(from: 0.35, to: 0.35 + delta)
                } else {
                    let delta = min(0.24, Double((midY - (stripTopY + 24)) / screenHeight))
                    dragVertical(from: 0.60, to: 0.60 - delta)
                }
            }
            Thread.sleep(forTimeInterval: 0.45)
        }
        Thread.sleep(forTimeInterval: 0.4)
        XCTAssertTrue(noAnswer.exists, "No answer must still be on screen before point tap")
        XCTAssertFalse(workPill.isHittable, "agent work pill must be hidden before tapping No answer")
        XCTAssertFalse(jumpPill.isHittable, "scroll-to-bottom pill must be hidden before tapping No answer")

        let pointBefore = noAnswer.frame
        let tapPoint = noAnswer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        tapPoint.tap()
        poll("answer_request_for_owner sent for call card No answer") {
            self.calls().contains { call in
                guard call["tool"] as? String == "answer_request_for_owner",
                    let args = call["args"] as? [String: Any],
                    args["ref"] as? String == self.cardRef,
                    let options = args["options"] as? [String]
                else { return false }
                return options == ["no-answer"]
            }
        }
        XCTAssertFalse(element(AID.agentWorkPage).exists, "tapping No answer must not open Working on")
        XCTAssertFalse(
            text("Anything else before Friday?").isHittable,
            "tapping No answer must not trigger scroll-to-bottom jump (tapped at \(fmtRect(pointBefore)))"
        )
    }

    private func dragVertical(from startY: Double, to endY: Double) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: startY))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: endY))
        start.press(forDuration: 0.05, thenDragTo: end)
    }

    private func fmt(_ value: CGFloat) -> String { String(format: "%.1f", Double(value)) }
    private func fmtRect(_ rect: CGRect) -> String {
        "(\(fmt(rect.minX)),\(fmt(rect.minY)) \(fmt(rect.width))x\(fmt(rect.height)))"
    }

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
