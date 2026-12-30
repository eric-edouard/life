import XCTest

@MainActor internal final class ComputerUpdateTests: FlowTest {
    internal func testOlderPhoneCanUpdateComputer() throws {
        let id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"
        let status = """
            {"platform":"mac","phase":"available","current":"1.0.0","target":"2.0.0","offerId":"\(id)"}
            """
        try Data(status.utf8).write(to: dir.appending(path: "host-update.json"))
        launch(
            "SE1", open: "life://open?screen=settings/computer/updates", extraArguments: ["-e2eHostProtocol", "99-99"])
        appears(text("Updates for both devices"), "both updates")
        let button = app.buttons["Update computer"].firstMatch
        appears(button, "the computer offer stays reachable on an older phone")
        for _ in 0..<4 where !button.isHittable { app.swipeUp() }
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "computer-offer"
        shot.lifetime = .keepAlways
        add(shot)
        button.tap()
        poll("the phone answers the exact offer") {
            calls().contains { call in
                let decision = call["hostUpdate"] as? [String: String]
                return decision?["action"] == "update" && decision?["offerId"] == id
            }
        }
    }

    deinit { _ = () }
}
