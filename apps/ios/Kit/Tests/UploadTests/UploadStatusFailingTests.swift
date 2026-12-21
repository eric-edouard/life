import Foundation
import Testing
import Upload

// The one moment uploads start failing, which a "Hey Life" ask waiting on its words hears of.

@Test func uploadsStartFailingOnceNotOnEveryReadWhileTheyFail() {
    let failing = UploadStatus(lastError: "Made-up failure")
    #expect(failing.startedFailing(after: nil))
    #expect(failing.startedFailing(after: UploadStatus()))
    #expect(!failing.startedFailing(after: UploadStatus(lastError: "Earlier made-up failure")))
    #expect(!UploadStatus().startedFailing(after: failing))
}
