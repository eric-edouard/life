import XCTest

/// BK1: Back is one button on every page (the owner, 2 Jan 2027): the same mark, weight, size, colour, glass and
/// place, in light and dark, on an iPhone and in each pose of the Duo. Read from the rendered pixels: which view drew
/// it says nothing about how it looks.
@MainActor internal final class BK1BackLooksTheSameTests: FlowTest {
    /// Longer than a page's zoom or push.
    private static let arrives: TimeInterval = 2
    /// Inner box around the chevron mark itself (26 pt centered on Back's center), excluding scrolled content outside
    /// the glass circle.
    private static let glyphBox: CGFloat = 26
    /// Maximum fraction of mismatched chevron silhouette pixels vs Pendant's system Back.
    /// Unified native Back + `ToolbarBackItem` match within < 3%; custom `Glyph(.back)` or wrong weight/position
    /// exceeds 20%.
    private static let maxMaskMismatch: Double = 0.08
    /// Maximum RGB channel spread (`max(R,G,B) - min(R,G,B)`) difference for chevron foreground pixels vs Pendant's
    /// neutral system tint (catches cream `Palette.fg` tint leaking onto Back).
    private static let maxChromaDiff: Double = 8.0
    private static let chat =
        "chat:whatsapp|33600000001@s.whatsapp.net".addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
    private static let checkout = "dec_00000000c0ec"

    private struct Look {
        let frame: CGRect
        /// Binary mask of chevron pixels (1 where pixel stands out from local glass fill, 0 otherwise).
        let mask: [UInt8]
        /// Average RGB chroma (`max(R,G,B) - min(R,G,B)`) of chevron foreground pixels.
        let chroma: Double
    }

    private static func deviceHinge() -> NSObject? {
        guard XCUIDevice.shared.responds(to: NSSelectorFromString("hinge")) else { return nil }
        return XCUIDevice.shared.value(forKey: "hinge") as? NSObject
    }

    private static func setHingeAngle(_ angle: CGFloat) { deviceHinge()?.setValue(angle, forKey: "angle") }

    internal func testBackOnAniPhoneOrFoldedDuo() throws { try sameOnEveryPage("folded", 0, .portrait) }

    internal func testBackOnTheDuoOpenUpright() throws {
        guard Self.deviceHinge() != nil else { throw XCTSkip("only the Duo unfolds") }
        try sameOnEveryPage("open upright", .pi, .landscapeLeft)
    }

    /// The pages that could draw their own, each against the Pendant's, whose Back is the system's.
    private var pages: [(String, (String) -> Void)] {
        [
            (
                "Pendant",
                {
                    self.launch(
                        "H1", open: "life://open?screen=pendant",
                        extraArguments: ["-fakePendant", "bluetoothOff", "-appearance", $0])
                }
            ),
            (
                "Settings",
                { self.launch("SE1", open: "life://open?screen=settings", extraArguments: ["-appearance", $0]) }
            ),
            (
                "chat",
                { self.launch("MS19", open: "life://open?ref=\(Self.chat)", extraArguments: ["-appearance", $0]) }
            ),
            ("plugin chat", { self.openPluginChat($0) }),
            ("setup", { self.openSetup($0) }),
            ("checkout", { self.openCheckoutWithHistory($0) }),
        ]
    }

    private func sameOnEveryPage(_ pose: String, _ angle: CGFloat, _ orientation: UIDeviceOrientation) throws {
        executionTimeAllowance = 600
        continueAfterFailure = true
        addTeardownBlock { @MainActor in
            XCUIDevice.shared.orientation = .portrait
            Self.setHingeAngle(0)
        }
        Self.setHingeAngle(angle)
        XCUIDevice.shared.orientation = orientation
        for appearance in ["Dark", "Light"] {
            var first: Look?
            for (page, open) in pages {
                open(appearance)
                let what = "\(page), \(pose), \(appearance)"
                appears(back.firstMatch, "Back: \(what)")
                Thread.sleep(forTimeInterval: Self.arrives)
                // On a modal that also places Close above Back on Duo's vertical rail (`checkout`), Back sits in the
                // second rail slot directly below Close — compare its own chevron crop and check X alignment.
                let sharesRailWithClose =
                    page == "checkout" && app.buttons["Close"].firstMatch.exists
                    && back.firstMatch.frame.minX > app.frame.width * 0.7
                let look = try look(
                    of: back.firstMatch, in: sharesRailWithClose ? nil : first?.frame, what)
                guard let like = first else {
                    first = look
                    continue
                }
                XCTAssertEqual(look.frame.midX, like.frame.midX, accuracy: 1.5, "Back's place across: \(what)")
                if !sharesRailWithClose {
                    XCTAssertEqual(look.frame.midY, like.frame.midY, accuracy: 1.5, "Back's place down: \(what)")
                }
                XCTAssertEqual(look.mask.count, like.mask.count, what)
                let mismatched = zip(look.mask, like.mask).reduce(0) { $0 + ($1.0 != $1.1 ? 1 : 0) }
                let mismatchRate = Double(mismatched) / Double(max(look.mask.count, 1))
                let chromaDiff = abs(look.chroma - like.chroma)
                print(
                    "BK1 \(what): \(look.frame) maskMismatch=\(String(format: "%.4f", mismatchRate)) chromaDiff=\(String(format: "%.2f", chromaDiff))"
                )
                XCTAssertLessThan(
                    mismatchRate, Self.maxMaskMismatch,
                    "Back glyph/weight/size/position differs: \(what) (\(mismatchRate))")
                XCTAssertLessThan(
                    chromaDiff, Self.maxChromaDiff,
                    "Back colour tint differs: \(what) (chroma \(look.chroma) vs \(like.chroma))")
            }
        }
    }

    /// Crops the chevron area centered on `place` (or `button.frame` for the reference) and extracts its normalized
    /// foreground silhouette mask + RGB chroma, invariant to translucent glass refracting scrolled content behind it.
    private func look(of button: XCUIElement, in place: CGRect?, _ what: String) throws -> Look {
        let screen = app.screenshot()
        let whole = XCTAttachment(screenshot: screen)
        (whole.name, whole.lifetime) = (what, .keepAlways)
        add(whole)
        let oriented = Self.normalizedImage(screen.image)
        let image = try XCTUnwrap(oriented.cgImage)
        let appFrame = app.frame
        let center = place ?? button.frame
        let scale = CGFloat(image.width) / appFrame.width
        let imagePoint = CGPoint(x: center.midX * scale, y: center.midY * scale)
        let side = Self.glyphBox * scale
        let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        let crop = CGRect(x: imagePoint.x - side / 2, y: imagePoint.y - side / 2, width: side, height: side)
            .integral
            .intersection(bounds)
        let part = try XCTUnwrap(crop.isEmpty ? nil : image.cropping(to: crop), "Back is off the screen: \(what)")
        let close = XCTAttachment(image: UIImage(cgImage: part))
        (close.name, close.lifetime) = ("Back: \(what)", .keepAlways)
        add(close)

        let w = part.width
        let h = part.height
        var rgba = [UInt8](repeating: 0, count: w * h * 4)
        CGContext(
            data: &rgba, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )?
        .draw(part, in: CGRect(x: 0, y: 0, width: w, height: h))

        // Estimate local glass fill luminance from the border ring of the crop, then segment the chevron stroke.
        var borderLuma: [Double] = []
        var allLuma = [Double](repeating: 0, count: w * h)
        for y in 0..<h {
            for x in 0..<w {
                let i = (y * w + x) * 4
                let luma = 0.299 * Double(rgba[i]) + 0.587 * Double(rgba[i + 1]) + 0.114 * Double(rgba[i + 2])
                allLuma[y * w + x] = luma
                if x < 3 || x >= w - 3 || y < 3 || y >= h - 3 { borderLuma.append(luma) }
            }
        }
        borderLuma.sort()
        let bgLuma = borderLuma.isEmpty ? 0 : borderLuma[borderLuma.count / 2]

        var mask = [UInt8](repeating: 0, count: w * h)
        var chromaSum = 0.0
        var fgCount = 0
        for idx in 0..<(w * h) where abs(allLuma[idx] - bgLuma) > 55 {
            mask[idx] = 1
            let i = idx * 4
            let r = Double(rgba[i])
            let g = Double(rgba[i + 1])
            let b = Double(rgba[i + 2])
            chromaSum += max(r, max(g, b)) - min(r, min(g, b))
            fgCount += 1
        }
        XCTAssertGreaterThan(fgCount, 0, "No chevron pixels detected in Back crop: \(what)")
        let chroma = fgCount > 0 ? chromaSum / Double(fgCount) : 0
        return Look(frame: button.frame, mask: mask, chroma: chroma)
    }

    private static func normalizedImage(_ image: UIImage) -> UIImage {
        guard image.imageOrientation != .up else { return image }
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: image.size))
        }
    }

    private func openPluginChat(_ appearance: String) {
        app.terminate()
        app.launchArguments = ["-e2e", "-pluginChatDemo", "answer", "-appearance", appearance]
        app.launch()
    }

    private func openSetup(_ appearance: String) {
        let setup = """
            {"isBegun":true,"hasCompletedFlow":false,"answered":[],"left":[],
             "hasNoPendant":true,"skippedAccesses":[],"page":"health",
             "laterPages":[]}
            """
        let record = setup.utf8.map { String(format: "%02x", $0) }.joined()
        launch("S1", extraArguments: ["-onboarding", "<\(record)>", "-appearance", appearance])
        let notNow = app.buttons["Not now"].firstMatch
        appears(notNow, "setup's first page")
        notNow.tap()
    }

    /// The site's own Back comes once it has somewhere to go back to: his bank's window, opened and closed.
    private func openCheckoutWithHistory(_ appearance: String) {
        launch("BT1", extraArguments: ["-e2eFaceID", "YES", "-appearance", appearance])
        appears(field, "the thread")
        step(1)
        openCard(Self.checkout)
        tap(AID.browserTurnOpen(Self.checkout))
        poll("the page") { element(AID.browserTurnSite).label == "shop.example" }
        comesToRest(element(AID.browserTurnFillCard))
        element(AID.browserTurnSurface).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8)).tap()
        keyboardComesUp("the number pad")
        app.keys["4"].tap()
        tap(AID.browserTurnCloseWindow)
        appears(element(AID.browserTurnBack), "the site's Back")
    }
}
