import XCTest

/// LI1: Settings asks where his passwords are before it asks for any file; each app has its own guide, and a file, with
/// how to get one, is the last resort.
@MainActor final class LI1LoginImportTests: FlowTest {
    func testEveryAppHasItsGuideAndAFileComesLast() {
        launch("PR1", open: "life://open?screen=settings/privacy/saved-logins")
        let start = app.buttons["Import logins"]
        appears(start, "Import logins")
        start.tap()
        for source in ["apple", "onePassword", "chrome", "other"] {
            appears(element("logins.source.\(source)"), source)
        }
        XCTAssertFalse(app.buttons["Choose file"].exists)
        keep("sources")
        element("logins.source.apple").tap()
        appears(app.buttons["Open Passwords"], "the button that opens Passwords")
        keep("guide")
        app.buttons["Use a file instead"].tap()
        appears(app.buttons["Choose file"], "the last resort")
        keep("file")
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
