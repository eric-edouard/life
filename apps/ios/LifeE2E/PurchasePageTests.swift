import XCTest

@MainActor final class PurchasePageTests: FlowTest {
    func testPurchasePictures() throws {
        launch("SI1", extraArguments: ["-e2ePurchasePictures", "YES"])
        let names = [
            "ask", "none", "paying", "bank", "paid", "changed", "same", "unknown", "hand", "expired", "mac", "refused",
            "withdrawn",
        ]
        for name in names {
            for mode in ["light", "dark"] {
                for size in ["normal", "large"] {
                    let file = "\(name)-\(mode)-\(size).png"
                    let url = dir.appending(path: file)
                    poll(file) { FileManager.default.fileExists(atPath: url.path) }
                    let image = try XCTUnwrap(UIImage(contentsOfFile: url.path))
                    XCTAssertEqual(image.size.width, 390)
                    XCTAssertGreaterThan(image.size.height, 60)
                    let shot = XCTAttachment(image: image)
                    shot.name = file
                    shot.lifetime = .keepAlways
                    add(shot)
                }
            }
        }
        XCTAssertTrue(answers().isEmpty)
    }
}
