import XCTest

/// PL2 (A5): the floating jump button fades out and stops taking taps while an open
/// inline call card's answers sit under them, and returns once the answers scroll clear. Also verifies the inline call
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

        let jumpPill = app.buttons["Scroll to bottom"]
        appears(field, "Ask field at bottom of thread")
        let screenHeight = app.frame.height
        let noAnswer = element(AID.askAnswer(cardRef, "no"))
        let stripBottomY = field.frame.minY
        let stripTopY = stripBottomY - 80
        let targetMidY = stripBottomY - 40
        var placedInStrip = false
        for step in 0..<20 {
            if noAnswer.exists {
                let midY = noAnswer.frame.midY
                if midY >= stripTopY && midY <= stripBottomY {
                    placedInStrip = true
                    break
                }
                if midY < stripTopY {
                    let delta = max(0.05, min(0.18, Double((targetMidY - midY) * 0.65 / screenHeight)))
                    dragVertical(from: 0.40, to: 0.40 + delta)
                } else {
                    let delta = max(0.05, min(0.20, Double((midY - targetMidY) * 0.65 / screenHeight)))
                    dragVertical(from: 0.58, to: 0.58 - delta)
                }
            } else {
                dragVertical(from: 0.30, to: 0.72)
            }
            Thread.sleep(forTimeInterval: 0.4)
            if step == 19 && noAnswer.exists {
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

        saveShot("pills-faded-\(mode)")

        // The jump button must be faded out and non-hittable while the open card's answers stand in the strip.
        XCTAssertFalse(jumpPill.isHittable, "scroll-to-bottom pill must not be hittable over card answers")

        // 2. Scroll the call card up clear of the bottom strip (still > 1 screen above the bottom): the jump button returns.
        for _ in 0..<4 {
            if noAnswer.exists && noAnswer.frame.maxY < stripTopY - 40 { break }
            dragVertical(from: 0.65, to: 0.35)
            Thread.sleep(forTimeInterval: 0.45)
        }
        Thread.sleep(forTimeInterval: 0.4)
        saveShot("pills-returned-\(mode)")

        appears(jumpPill, "scroll-to-bottom pill returns once answers scroll clear")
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
        XCTAssertFalse(jumpPill.isHittable, "scroll-to-bottom pill must be hidden before tapping No answer")

        let pointBefore = noAnswer.frame
        let tapPoint = noAnswer.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        tapPoint.tap()
        poll("answer_request_for_owner sent for call card No answer") {
            self.calls().contains { call in
                guard call["tool"] as? String == "answer_request_for_owner",
                    call["ref"] as? String == self.cardRef,
                    let options = call["options"] as? [String]
                else { return false }
                return options == ["no"]
            }
        }
        XCTAssertFalse(
            text("Anything else before Friday?").isHittable,
            "tapping No answer must not trigger scroll-to-bottom jump (tapped at \(fmtRect(pointBefore)))"
        )
    }

    private func dragVertical(from startY: Double, to endY: Double) {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: startY))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: endY))
        // Slow, then held: a flick would carry the card past the strip.
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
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
