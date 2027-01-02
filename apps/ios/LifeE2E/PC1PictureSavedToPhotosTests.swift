import XCTest

/// PC1: a picture an agent made, kept with no extension, is an image to the share sheet and goes to Photos in one tap.
@MainActor internal final class PC1PictureSavedToPhotosTests: FlowTest {
    internal func testAPictureIsSavedAndSharedAsAnImage() {
        launch("PC1")
        askLife("Show me the picture")
        let picture: XCUIElement = app.buttons["Picture"].firstMatch
        appears(picture, "the picture in the answer")
        tapAtRest(picture)

        let save: XCUIElement = app.buttons["Save to Photos"].firstMatch
        poll("Save, once the picture is here") { save.exists && save.isEnabled }
        let share: XCUIElement = app.buttons["Share"].firstMatch
        let place: CGRect = share.frame
        shoot("the page")

        save.tap()
        // iOS asks once per install, to add only; the tick stays two seconds, so neither is waited for alone.
        let allow: XCUIElement = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        let saved: XCUIElement = app.buttons["Saved to Photos"].firstMatch
        poll("the tick, or iOS's question") { saved.exists || allow.exists }
        if !saved.exists {
            shoot("iOS asks")
            allow.tap()
        }
        appears(saved, "the tick, in place")
        XCTAssertEqual(share.frame, place, "Share stays where it was")
        shoot("saved")

        share.tap()
        appears(text("Save Image"), "Save Image, in the system's share sheet")
        shoot("share sheet")
    }

    private func shoot(_ name: String) {
        let shot: XCTAttachment = .init(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    deinit { _ = () }
}
