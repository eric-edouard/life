import Foundation
import Testing
import Upload

// Since when uploads have failed, which a "Hey Life" ask waiting on its words holds before saying so.

@Test func uploadsFailingKeepTheirFirstInstantUntilOneGoesThrough() {
    let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
    let failing = UploadStatus(lastError: "Made-up failure")
    #expect(failing.failingSince(was: nil, now: t0) == t0)
    #expect(failing.failingSince(was: t0, now: t0.addingTimeInterval(30)) == t0)
    #expect(UploadStatus().failingSince(was: t0, now: t0.addingTimeInterval(30)) == nil)
}
