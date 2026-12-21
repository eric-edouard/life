@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing

// Amendment 1 of the Face ID plan: a phone ask's live answer confirms Life's Face ID check in place (21 Dec 2026).

@Test func aFaceIDLineDecodesItsCardAndVersion() {
    let json = #"{"kind":"face_id","ref":"dec_000000000001","cardVersion":"0123456789abcdef"}"#
    let line = MainSessionLine(Data(json.utf8))
    #expect(line == .faceID(ref: "dec_000000000001", cardVersion: "0123456789abcdef"))
    #expect(MainSessionLine(Data(#"{"kind":"face_id","ref":"dec_000000000001"}"#.utf8)) == nil)
}

@Test func theRowPromptsOnceThenVerifiesOrOffersTryAgain() {
    var check = InlineFaceID(ref: "dec_000000000001", cardVersion: "v")
    #expect(check.phase == .confirming)
    let first = check.begin()
    // One check at a time: a redraw while it runs never prompts again.
    let second = check.begin()
    #expect(first && !second)
    check.ended(isVerified: false)
    #expect(check.phase == .notConfirmed && !check.isPrompting)
    // Not confirmed never prompts by itself: only his Try again does.
    let unasked = check.begin()
    #expect(!unasked)
    check.retry()
    #expect(check.phase == .confirming)
    let again = check.begin()
    #expect(again)
    check.ended(isVerified: true)
    #expect(check.phase == .verified)
    check.retry()
    let afterVerified = check.begin()
    #expect(check.phase == .verified && !afterVerified)
}

@Test func theGlyphFollowsTheDevicesMethod() {
    #expect(InlineFaceID.Method.faceID.symbol == "faceid")
    #expect(InlineFaceID.Method.touchID.symbol == "touchid")
    #expect(InlineFaceID.Method.opticID.symbol == "opticid")
    #expect(InlineFaceID.Method.passcode.symbol == "lock.fill")
}

@MainActor @Test func theLiveAnswerHoldsOneCheckAcrossReplays() async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    let (stream, hold): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream.makeStream()
    defer { hold.finish() }
    let faceID = Data(#"{"kind":"face_id","ref":"dec_000000000001","cardVersion":"v1"}"#.utf8)
    life.asked = { progress in
        progress(Data(#"{"kind":"thinking","entry":4}"#.utf8))
        progress(faceID)
        progress(faceID)
        for await _ in stream { break }
        return #"{"kind":"reply","entry":4,"text":"Done.","refs":[],"acts":[]}"#
    }
    let id: UUID = try #require(thread.ask("My passport number?", screen: MainSessionScreen()))
    try await until { thread.live[id]?.faceID != nil }
    let live: LiveAnswer = try #require(thread.live[id])
    let began = live.faceID?.begin()
    #expect(began == true)
    try await Task.sleep(for: .milliseconds(20))
    // The repeated line keeps the running check.
    #expect(live.faceID?.isPrompting == true && live.faceID?.cardVersion == "v1")
    hold.finish()
}
