import XCTest

/// RH1, regression case `reply-header`: words sent from a request's page. Their bubble names the request over them, opens
/// it, never says its title twice, and keeps its place and height once Life's record takes it over. Made-up people only.
@MainActor internal final class RH1ReplyHeaderTests: FlowTest {
    private static let mail = "dec_000000000061"

    internal func testAReplyNamesTheRequestAndOpensIt() {
        launch("RH1", open: "life://open?ref=\(Self.mail)", extraArguments: ["-appearance", "Light"])
        let words: XCUIElement = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH 'Ask Life to change'")).firstMatch
        appears(element(AID.askAnswer(Self.mail, "send")), "the request's page")
        appears(words, "the field, about this draft")
        words.tap()
        appears(app.keyboards.firstMatch, "the keyboard")
        words.typeText("Send it to Sam instead")
        // A busy simulator drops keys: what counts is that the bubble says what the field held.
        let written: String = words.value as? String ?? ""
        XCTAssertFalse(written.isEmpty)
        // The field's Send, never the draft's own.
        let send: XCUIElement = app.buttons
            .matching(NSPredicate(format: "label == 'Send' AND NOT identifier BEGINSWITH 'ask.answer.'")).firstMatch
        appears(send, "the field's Send")
        send.tap()
        let header: XCUIElement = element(AID.replyHeader)
        appears(header, "the bubble's header")
        appears(text("Sam gets it instead."), "Life's answer")
        XCTAssertTrue(text(written).exists)
        XCTAssertFalse(text("About Send the garden plan to Nora: \(written)").exists)
        XCTAssertEqual(header.label, "About Send the garden plan to Nora, Draft mail")
        XCTAssertGreaterThanOrEqual(header.frame.height, 44)
        for _ in 0..<3 where app.keyboards.firstMatch.exists { dragTheKeyboardAway() }
        Thread.sleep(forTimeInterval: 1)
        photograph("reply header")
        let pill: XCUIElement = element("thread.sessionPill")
        if pill.exists { XCTAssertGreaterThan(header.frame.minY, pill.frame.maxY, "nothing stands over the header") }
        let size: CGSize = header.frame.size

        header.tap()
        appears(back, "the request's page again")
        appears(text("garden-plan.pdf"), "its mail")

        step(1)
        launch("RH1", reset: false, extraArguments: ["-appearance", "Dark"])
        appears(header, "the header, from Life's record")
        XCTAssertEqual(header.frame.size, size, "the record draws the bubble the tap drew")
        photograph("reply header recorded, dark")
        let ask: [String: Any]? = calls().first { $0["tool"] as? String == "ask_life" && $0["words"] != nil }
        XCTAssertEqual(ask?["about"] as? String, "Send the garden plan to Nora")
    }

    private func photograph(_ name: String) {
        let shot: XCTAttachment = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    deinit { _ = () }
}
