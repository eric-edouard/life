import XCTest

/// PC1: a picture an agent made, kept with no extension, is an image to the share sheet and goes to Photos in one tap.
@MainActor internal final class PC1PictureSavedToPhotosTests: FlowTest {
    internal func testAPictureIsSavedAndSharedAsAnImage() {
        // iOS asks again, as on a fresh install: an earlier run's answer never decides this one.
        app.resetAuthorizationStatus(for: .photos)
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
        let allow: XCUIElement = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Allow"].firstMatch
        let saved: XCUIElement = app.buttons["Saved to Photos"].firstMatch
        Thread.sleep(forTimeInterval: 1)
        shoot("after the tap")
        appears(allow, "iOS asks, to add only")
        allow.tap()
        appears(saved, "the tick, in place")
        XCTAssertEqual(share.frame, place, "Share stays where it was")
        shoot("saved")

        share.tap()
        let saveImage: XCUIElement = text("Save Image")
        appears(saveImage, "Save Image, in the system's share sheet")
        poll("Save Image, on screen once the sheet has risen") { saveImage.isHittable }
        Thread.sleep(forTimeInterval: 1)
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
