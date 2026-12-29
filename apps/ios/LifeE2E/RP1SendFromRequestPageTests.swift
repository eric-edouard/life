import XCTest

/// RP1, regression case `send-from-request-page`: a mail sent from its request page. The matter stands under the title,
/// nothing moves from Send until the page goes back, and no rating comes in under it. Made-up people only.
@MainActor internal final class RP1SendFromRequestPageTests: FlowTest {
    private static let mail = "dec_000000000061"

    internal func testNothingMovesWhileTheMailGoes() {
        launch(
            "RP1", open: "life://open?ref=\(Self.mail)",
            extraArguments: ["-e2eKeepAnimations", "YES", "-appearance", "Dark"])
        let send: XCUIElement = element(AID.askAnswer(Self.mail, "send"))
        poll("the mail, its Send in reach") { send.exists && send.isHittable }
        let file: XCUIElement = text("garden-plan.pdf")
        let title: XCUIElement = text("Send the garden plan to Nora")
        let matter: XCUIElement = app.buttons["Part of Plan autumn cabin trip"]
        // The page has opened and rests.
        Thread.sleep(forTimeInterval: 1)
        XCTAssertGreaterThan(matter.frame.midY, title.frame.maxY, "the matter stands under the title")
        XCTAssertLessThanOrEqual(matter.frame.midY - title.frame.maxY, 36, "the matter sits directly under the title")
        let (fileTop, titleLeft): (CGFloat, CGFloat) = (file.frame.minY, title.frame.minX)
        send.tap()
        var looks = 0
        let end = Date.now.addingTimeInterval(12)
        while back.exists, Date.now < end {
            guard let page = try? app.snapshot(), let shown = Self.find("garden-plan.pdf", in: page) else { break }
            // The page is leaving once its title moves sideways.
            guard Self.find("Send the garden plan to Nora", in: page)?.frame.minX == titleLeft else { break }
            XCTAssertEqual(shown.frame.minY, fileTop, accuracy: 1, "the mail stays put (look \(looks))")
            XCTAssertNil(Self.find("How am I doing?", in: page), "no rating under a mail just sent")
            looks += 1
        }
        XCTAssertGreaterThan(looks, 3, "the page was watched while the mail went")
        vanishes(back, "the request page, once the mail went")
        XCTAssertEqual(sends().count, 1)
    }

    private static func find(_ words: String, in root: XCUIElementSnapshot) -> XCUIElementSnapshot? {
        if root.label.contains(words) { return root }
        for child in root.children { if let found = find(words, in: child) { return found } }
        return nil
    }

    deinit { _ = () }
}
