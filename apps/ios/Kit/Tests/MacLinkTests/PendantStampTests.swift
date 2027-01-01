import Testing

@testable import MacLink

@Test func onlyProofSaysAnotherPhonePairedThePendant() {
    #expect(PendantStamp.isFromAnotherPhone(saved: "old phone", here: .missing))
    #expect(PendantStamp.isFromAnotherPhone(saved: "old phone", here: .found("new phone")))
    #expect(!PendantStamp.isFromAnotherPhone(saved: "this phone", here: .found("this phone")))
    // Locked before the first unlock: a background launch must not drop his pendant.
    #expect(!PendantStamp.isFromAnotherPhone(saved: "this phone", here: .unreadable))
}
