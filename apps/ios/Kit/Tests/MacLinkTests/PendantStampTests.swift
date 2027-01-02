import Foundation
import Testing

@testable import MacLink

@Test func onlyProofSaysAnotherPhonePairedThePendant() {
    #expect(PendantStamp.isFromAnotherPhone(saved: "old phone", here: .missing))
    #expect(PendantStamp.isFromAnotherPhone(saved: "old phone", here: .found("new phone")))
    #expect(!PendantStamp.isFromAnotherPhone(saved: "this phone", here: .found("this phone")))
    // Locked before the first unlock: a background launch must not drop his pendant.
    #expect(!PendantStamp.isFromAnotherPhone(saved: "this phone", here: .unreadable))
}

@Test func rememberedPendantRoundTripsAndRejectsGarbage() {
    let id = UUID()
    let limitless = RememberedPendant(id: id, kind: "limitless")
    #expect(RememberedPendant.parse(limitless.encoded) == limitless)
    let unknownKind = RememberedPendant(id: id, kind: nil)
    #expect(RememberedPendant.parse(unknownKind.encoded) == unknownKind)
    #expect(RememberedPendant.parse("\(id.uuidString)|") == unknownKind)
    #expect(RememberedPendant.parse("not-a-uuid|limitless") == nil)
    #expect(RememberedPendant.parse("") == nil)
}
