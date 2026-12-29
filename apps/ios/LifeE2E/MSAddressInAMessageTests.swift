import XCTest

/// MSAddress: an address someone wrote is a link: a tap opens it in the one maps app here, or asks which of the two. Made-up
/// people only (`read_messaging_chat_page_addresses`).
@MainActor internal final class MSAddressInAMessageTests: FlowTest {
    private var address: XCUIElement {
        app.links.matching(NSPredicate(format: "label CONTAINS %@", "rue Bleue")).firstMatch
    }

    private func openTheChat(_ extraArguments: [String] = []) {
        launch("MSAddress", extraArguments: extraArguments)
        tap(AID.messagingTab)
        tap(AID.chatRow)
        appears(address, "the second address of the message, as a link")
        shoot()
    }

    internal func testOneMapsAppOpensAtOnce() {
        openTheChat()
        tapMiddle(of: address)
        let maps: XCUIApplication = .init(bundleIdentifier: "com.apple.Maps")
        XCTAssertTrue(maps.wait(for: .runningForeground, timeout: 20), "Apple Maps, the only one on a simulator")
        maps.terminate()
    }

    internal func testTwoMapsAppsAreOffered() {
        openTheChat(["-e2eEveryApp", "YES"])
        tapMiddle(of: address)
        appears(app.buttons["Open in Google Maps"].firstMatch, "Google Maps, in the menu")
        XCTAssertTrue(app.buttons["Open in Apple Maps"].firstMatch.exists, "Apple Maps, in the menu")
        XCTAssertTrue(app.staticTexts["3 rue Bleue"].firstMatch.exists, "the address, over the choice")
        shoot()
    }

    private func shoot() {
        let shot: XCTAttachment = .init(screenshot: app.screenshot())
        shot.lifetime = .keepAlways
        add(shot)
    }

    deinit { _ = () }
}
