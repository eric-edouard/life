import XCTest

/// PH1: the thread's header is one level row, and a page opened from its buttons shows its own once its zoom has ended.
@MainActor internal final class PH1PhoneHeaderTests: FlowTest {
    /// Longer than a page's zoom: what it hides stays hidden after it.
    private static let zoomEnds: TimeInterval = 2
    /// A cream mark on the dark bar is about 250, the bar alone under 60.
    private static let drawnMark: UInt8 = 150

    private var gear: XCUIElement { app.buttons["thread.settings"].firstMatch }
    private var pageGear: XCUIElement { app.buttons["pendant.settings"].firstMatch }

    /// Xcode 27.3 adds `XCUIDevice.hinge` (`XCUIHinge`); hosted CI builds with Xcode 27.2, so look it up dynamically.
    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    private func open() {
        launch("H1", extraArguments: ["-fakePendant", "bluetoothOff", "-appearance", "Dark"])
        appears(gear, "Settings")
        appears(app.buttons[AID.sessionPill], "the session pill")
        Thread.sleep(forTimeInterval: Self.zoomEnds)
    }

    internal func testThePillIsLevelWithTheTopButtons() throws {
        open()
        try XCTSkipIf(Self.deviceHinge() != nil, "the Duo's pill has a place of its own")
        XCTAssertEqual(app.buttons[AID.sessionPill].frame.midY, gear.frame.midY, accuracy: 1)
    }

    /// With agents at work the pill has a second row: level with the buttons where they stand beside it, whole and on
    /// screen in every pose, closed and open.
    internal func testTheAgentsRowKeepsThePillLevelInEachPose() {
        executionTimeAllowance = 300
        inEachPose { pose in
            launch("AW1", extraArguments: ["-fakePendant", "bluetoothOff", "-appearance", "Dark"])
            let pill = app.buttons[AID.sessionPill].firstMatch
            appears(pill, "the session pill, \(pose)")
            poll("the agents, \(pose)") { pill.label.hasSuffix("4 agents working") }
            Thread.sleep(forTimeInterval: Self.zoomEnds)
            // As tall as the system's round buttons, which it draws larger on the Duo open and upright.
            XCTAssertEqual(pill.frame.height, pose == "open upright" ? 48 : 44, accuracy: 1, pose)
            if abs(gear.frame.midY - pill.frame.midY) < 60 {
                XCTAssertEqual(pill.frame.midY, gear.frame.midY, accuracy: 1, pose)
            }
            shot("agents, closed, \(pose)")
            pill.tap()
            let last = text("Comparing the last two quotes")
            appears(last, "the list, \(pose)")
            Thread.sleep(forTimeInterval: Self.zoomEnds)
            XCTAssertTrue(app.frame.contains(app.buttons[AID.sessionPillChangeModel].frame), pose)
            shot("agents, open, \(pose)")
        }
    }

    internal func testPagesFromTheTopButtonsShowTheirOwn() { opensEachPageAndComesBack(tapsPendantGear: true) }

    /// Unfolded and upright, the Duo draws the top buttons above the safe area, where no touch reached them. The Pendant's
    /// gear is left alone: it stands in the corner where the simulator's tap opens Control Center.
    internal func testTheTopButtonsAnswerOnTheDuoUnfoldedUpright() throws {
        guard Self.deviceHinge() != nil else { throw XCTSkip("only the Duo unfolds") }
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        Self.setHingeAngle(.pi)
        XCUIDevice.shared.orientation = .landscapeLeft
        opensEachPageAndComesBack(tapsPendantGear: false)
    }

    /// No pendant paired: no button about one in any pose, the others close up, and Settings still pairs one.
    internal func testNoPendantLeavesNoButtonAndSettingsPairsOne() {
        executionTimeAllowance = 300
        inEachPose { pose in
            launch("H1", extraArguments: ["-fakePendant", "lookingForUnknown", "-appearance", "Dark"])
            appears(gear, "Settings, \(pose)")
            Thread.sleep(forTimeInterval: Self.zoomEnds)
            XCTAssertFalse(topPendant.exists, "a Pendant button with none paired, \(pose)")
            XCTAssertFalse(app.buttons["Pair a pendant"].exists, "a pairing button, \(pose)")
            shot("unpaired, \(pose), Dark")
            tapAndRest(gear)
            tap(AID.settingsArea("pendant"))
            appears(app.buttons["Pair a pendant"], "pairing in Settings, \(pose)")
            shot("Settings pairs, \(pose)")
        }
    }

    private func inEachPose(_ check: (String) -> Void) {
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        var poses: [(String, CGFloat, UIDeviceOrientation)] = [("folded", 0, .portrait)]
        if Self.deviceHinge() != nil {
            poses += [("open sideways", .pi, .portrait), ("open upright", .pi, .landscapeLeft)]
        }
        for (pose, angle, orientation) in poses {
            Self.setHingeAngle(angle)
            XCUIDevice.shared.orientation = orientation
            check(pose)
        }
    }

    private var topPendant: XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Pendant, ")).firstMatch
    }

    private func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }

    private func opensEachPageAndComesBack(tapsPendantGear: Bool) {
        open()
        tapAndRest(topPendant)
        isDrawn(back, "the Pendant's Back")
        isDrawn(pageGear, "the Pendant's gear")
        if tapsPendantGear {
            tapAndRest(pageGear)
            isDrawn(back, "Back to the Pendant")
            tapAndRest(back)
            isDrawn(back, "the Pendant's Back, come back to")
            isDrawn(pageGear, "the Pendant's gear, come back to")
        }
        tapAndRest(back)
        isDrawn(gear, "the thread's gear")
        tapAndRest(gear)
        isDrawn(back, "Settings' Back")
        tapAndRest(back)
        isDrawn(gear, "the thread's gear again")
    }

    private func tapAndRest(_ button: XCUIElement) {
        button.tap()
        Thread.sleep(forTimeInterval: Self.zoomEnds)
    }

    /// The tree calls a button hittable while the system draws nothing in its place: only its pixels tell.
    private func isDrawn(_ button: XCUIElement, _ what: String) {
        guard button.exists, let image = button.screenshot().image.cgImage else {
            XCTFail("\(what) is missing")
            return
        }
        var pixels = [UInt8](repeating: 0, count: image.width * image.height)
        CGContext(
            data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
        )?
        .draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        XCTAssertGreaterThan(pixels.max() ?? 0, Self.drawnMark, "\(what) is not drawn")
    }
}
