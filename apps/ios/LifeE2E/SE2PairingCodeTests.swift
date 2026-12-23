import XCTest

/// SE2PairingCode: Settings → Privacy → Connected apps shows the connector address and lets the owner mint a one-use
/// pairing code (`mint_pairing_code`) right on the phone, showing the code and its expiry.
@MainActor internal final class SE2PairingCodeTests: FlowTest {
    internal func testGetAPairingCodeOnPhone() {
        launch("SE2")
        tap("thread.settings")
        tap(AID.settingsArea("computer"))
        tap(AID.settingsMore("computer"))
        tap(AID.settingsSection("devicesAndPairing"))
        tap(AID.pairingCodeMint)
        let codeValue: XCUIElement = element(AID.pairingCodeValue)
        appears(codeValue, "minted pairing code")
        XCTAssertEqual(codeValue.label, "ABC234")
        poll("one mint_pairing_code") {
            self.calls().filter { $0["tool"] as? String == "mint_pairing_code" }.count == 1
        }
        let shot: XCTAttachment = .init(screenshot: XCUIScreen.main.screenshot())
        shot.name = "devices-and-pairing-code"
        shot.lifetime = .keepAlways
        add(shot)
    }

    deinit { _ = () }
}
