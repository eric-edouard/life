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

/// A passcode set since ends that refusal alone, and sends nothing: the card is his to tap again.
@MainActor @Test func aPasscodeSetSinceForgetsOnlyThatRefusal() async {
    let runs = ActionRuns<String>()
    for (ref, isPasscodeMissing) in [("dec_passcode", true), ("dec_cancelled", false)] {
        var failure = ActionFailure(reason: "Nothing was sent.", retry: .allowed)
        failure.isPasscodeMissing = isPasscodeMissing
        let request = AnswerRequest(ref: ref, options: ["confirm"], cardVersion: "v1")
        await runs.performAnswer(request, under: ref, tap: nil) { [failure] emit in
            emit(.started)
            emit(.failed(failure))
        }
    }
    #expect(runs.isPasscodeMissing("dec_passcode") && !runs.isPasscodeMissing("dec_cancelled"))
    runs.passcodeWasSet { $0 }
    #expect(runs["dec_passcode"] == nil && runs.cardAnswer(on: "dec_passcode") == nil)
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
