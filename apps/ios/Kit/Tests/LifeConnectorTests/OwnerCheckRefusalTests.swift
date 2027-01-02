@testable import LifeActions
@testable import LifeNavigation
@testable import LifeThreadState
@testable import LifeWire
import LocalAuthentication
import Testing

/// Only the system's own "no passcode" proves one is missing.
@Test func onlyAMissingPasscodeIsSaidToBeMissing() {
    #expect(OwnerCheckRefusal(LAError(.passcodeNotSet)) == .noPasscode)
    #expect(OwnerCheckRefusal(LAError(.userCancel)) == .cancelled)
    #expect(OwnerCheckRefusal(LAError(.appCancel)) == .closed)
    #expect(OwnerCheckRefusal(LAError(.systemCancel)) == .closed)
    #expect(OwnerCheckRefusal(LAError(.biometryLockout)) == .lockedOut)
    for code in [LAError.authenticationFailed, .biometryNotAvailable, .biometryNotEnrolled, .invalidContext] {
        #expect(OwnerCheckRefusal(LAError(code)) == .unavailable)
    }
    #expect(OwnerCheckRefusal(nil) == .unavailable)
    #expect(OwnerCheckRefusal(CancellationError()) == .unavailable)
}

@Test func everyRefusalSaysNothingWasSentAndOnlyOneSendsHimToSettings() {
    let all: [OwnerCheckRefusal] = [.cancelled, .closed, .noPasscode, .lockedOut, .unavailable]
    for refusal in all {
        let line = refusal.line(setPasscode: "Set a passcode.")
        #expect(line.hasSuffix("Nothing was sent."))
        #expect(line.contains("Set a passcode.") == (refusal == .noPasscode))
    }
    #expect(all.filter(\.hasRemedy) == [.noPasscode, .lockedOut])
    #expect(PhoneBiometry(type: .faceID, canEvaluate: false, error: .passcodeNotSet).passcodePage.contains("Face ID"))
    #expect(PhoneBiometry(type: .touchID, canEvaluate: false, error: .passcodeNotSet).passcodePage.contains("Touch ID"))
}

/// What was set up since ends the refusal for want of it alone, and sends nothing: the card is his to tap again.
@MainActor @Test func aProtectionSetSinceForgetsOnlyThatRefusal() async {
    let runs = ActionRuns<String>()
    let refusals: [(String, DeviceProtection?)] = [
        ("dec_passcode", .passcode), ("dec_unlock", .biometrics), ("dec_cancelled", nil),
    ]
    for (ref, missing) in refusals {
        var failure = ActionFailure(reason: "Nothing was sent.", retry: .allowed)
        failure.missing = missing
        let request = AnswerRequest(ref: ref, options: ["confirm"], cardVersion: "v1")
        await runs.performAnswer(request, under: ref, tap: nil) { [failure] emit in
            emit(.started)
            emit(.failed(failure))
        }
    }
    runs.protectionAdded(keyOf: { $0 }) { _ in false }
    #expect(runs.missing("dec_passcode") == .passcode && runs.missing("dec_cancelled") == nil)
    runs.protectionAdded(keyOf: { $0 }) { $0 == .passcode }
    #expect(runs["dec_passcode"] == nil && runs.cardAnswer(on: "dec_passcode") == nil)
    #expect(runs.missing("dec_unlock") == .biometrics && runs.cardAnswer(on: "dec_unlock") != nil)
    runs.protectionAdded(keyOf: { $0 }) { $0 == .biometrics }
    #expect(runs["dec_unlock"] == nil && runs.cardAnswer(on: "dec_unlock") == nil)
    #expect(runs["dec_cancelled"] != nil && runs.cardAnswer(on: "dec_cancelled") != nil)
}

@Test func anInlineCheckForgetsWhyAtTheNextTap() {
    var check = InlineFaceID(ref: "dec_1", cardVersion: "v1")
    let first = check.begin()
    check.ended(isVerified: false, refusal: .noPasscode)
    #expect(first && check.phase == .notConfirmed && check.refusal == .noPasscode)
    let again = check.begin()
    #expect(again && check.refusal == nil)
}

/// The line keeps its room from his tap on, whatever the next check says; only a refusal he can act on is said there.
@Test func anInlineCheckKeepsTheRoomOfItsLine() {
    var check = InlineFaceID(ref: "dec_1", cardVersion: "v1")
    _ = check.begin()
    check.ended(isVerified: false, refusal: .cancelled)
    #expect(check.heldRefusal == nil)
    _ = check.begin()
    check.ended(isVerified: false, refusal: .noPasscode)
    _ = check.begin()
    #expect(check.refusal == nil && check.heldRefusal == .noPasscode)
    check.ended(isVerified: false, refusal: .cancelled)
    #expect(check.refusal == .cancelled && check.heldRefusal == .noPasscode)
}

/// Back with a passcode set, only the line goes: no check runs until his tap. Another reason stays.
@Test func aPasscodeSetSinceEndsOnlyTheInlineLine() {
    var check = InlineFaceID(ref: "dec_1", cardVersion: "v1")
    _ = check.begin()
    check.ended(isVerified: false, refusal: .noPasscode)
    check.passcodeWasSet()
    #expect(check.refusal == nil && check.phase == .notConfirmed && !check.isPrompting)
    let again = check.begin()
    check.ended(isVerified: false, refusal: .lockedOut)
    check.passcodeWasSet()
    #expect(again && check.refusal == .lockedOut)
}
