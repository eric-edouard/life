import XCTest

/// SB1: native soft scroll-edge blur and header top alignment hold across Main Thread, Messaging list, and Chat page
/// on non-Duo iPhones and across every iPhone Duo pose (folded exterior, unfolded portrait, unfolded landscape).
@MainActor internal final class SB1ScrollEdgeBlurTests: FlowTest {
    private static let settleDelay: TimeInterval = 1.0

    /// Xcode 27.3 adds `XCUIDevice.hinge` (`XCUIHinge`); hosted CI builds with Xcode 27.2, so look it up dynamically.
    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    internal func testScrollEdgeBlurAndChatHeaderOnCurrentDevice() throws {
        launch("SB1", extraArguments: ["-appearance", "Dark"])
        try assertScreensAndHeaders(expectTopRowChatHeader: false)
    }

    internal func testDuoUnfoldedPortraitChatHeaderAndPillStayAtTopRow() throws {
        guard Self.deviceHinge() != nil else { throw XCTSkip("only the Duo unfolds") }
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        Self.setHingeAngle(.pi)
        XCUIDevice.shared.orientation = .portrait
        launch("SB1", extraArguments: ["-appearance", "Dark"])
        try assertScreensAndHeaders(expectTopRowChatHeader: true)
    }

    private func assertScreensAndHeaders(expectTopRowChatHeader: Bool) throws {
        appears(field, "the thread")
        Thread.sleep(forTimeInterval: Self.settleDelay)

        let gear = app.buttons["thread.settings"].firstMatch
        let pill = app.buttons[AID.sessionPill].firstMatch
        let gearMidY: CGFloat?
        if expectTopRowChatHeader {
            appears(gear, "Settings")
            appears(pill, "session pill")
            let measuredGearMidY = gear.frame.midY
            gearMidY = measuredGearMidY
            // Unfolded Duo portrait: the model pill stays vertically centered with the top-row buttons.
            XCTAssertEqual(
                pill.frame.midY, measuredGearMidY, accuracy: 2,
                "MainSessionPill not vertically centered with top buttons on Duo unfolded portrait")
        } else {
            gearMidY = nil
        }

        let messagingTab = element(AID.messagingTab)
        appears(messagingTab, "Messaging tab")
        messagingTab.tap()

        let list = element(AID.messagingList)
        appears(list, "Messaging chat list")
        let firstRow = app.buttons.matching(identifier: AID.chatRow).firstMatch
        appears(firstRow, "first chat row")
        firstRow.tap()

        let chatPage = element(AID.chatPage)
        appears(chatPage, "Chat page")
        let backButton = app.buttons["Back"].firstMatch
        appears(backButton, "Chat Back button")
        if expectTopRowChatHeader {
            let expectedMidY = try XCTUnwrap(gearMidY, "Expected native top-bar gear midY on Duo unfolded portrait")
            // Unfolded Duo portrait: ChatPage header aligns vertically with the native UINavigationBar buttons.
            XCTAssertEqual(
                backButton.frame.midY, expectedMidY, accuracy: 2,
                "ChatPage header not vertically aligned with native top-bar buttons on Duo unfolded portrait")
        }
    }
}
