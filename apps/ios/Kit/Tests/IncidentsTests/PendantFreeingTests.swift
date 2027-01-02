import Incidents
import PendantProtocol
import Testing

@Test func aLimitlessIsFreedByItsButtonOnlyAfterTheCostIsSaid() {
    #expect(PendantFreeing.save.next(kind: .limitless) == .warn)
    #expect(PendantFreeing.warn.lead(holder: "your other iPhone").contains("erases"))
    #expect(PendantFreeing.warn.next(kind: .limitless) == .press)
    #expect(PendantFreeing.press.next(kind: .limitless) == nil)
    #expect(PendantFreeing.staysRed.next(kind: .limitless) == .press)
}

/// Letting go while it is still purple doesn't reset it, and a pendant in recovery mode ignores the presses.
@Test func theGestureIsHeldUntilPurpleGoesOut() {
    let lead = PendantFreeing.press.lead(holder: "your other iPhone")
    #expect(lead.contains("let go once the purple goes out"))
    #expect(lead.contains("Unplug") && lead.contains("steady red"))
}

/// An Omi keeps no tie to a phone: no button, no reset, nothing erased.
@Test func anOmiIsNeverReset() {
    #expect(PendantFreeing.save.next(kind: .omi) == nil)
    #expect(!PendantFreeing.mayHelp(.didNotPair, kind: .omi))
}

@Test func freeingIsOfferedWhereAnotherPhoneMayHoldIt() {
    for failure in [PendantPairing.Failure.scanTimedOut, .nothingAnswered, .didNotPair, .busyElsewhere] {
        #expect(PendantFreeing.mayHelp(failure, kind: .limitless))
        #expect(PendantFreeing.mayHelp(failure, kind: nil))
    }
    for failure in [PendantPairing.Failure.bluetoothOff, .bluetoothUnauthorized, .firmwareTooOld] {
        #expect(!PendantFreeing.mayHelp(failure, kind: .limitless))
    }
    #expect(!PendantFreeing.mayHelp(nil, kind: .limitless))
}

/// Forgetting it in Bluetooth settings strands its recordings, and a steady red one ignores the presses.
@Test func aStuckPairingSaysBothTraps() {
    #expect(PendantFreeing.stuckHelp.contains("Forget This Device"))
    #expect(PendantFreeing.stuckHelp.contains("10 seconds"))
    #expect(PendantFreeing.stuckHelp.contains("erases"))
}
