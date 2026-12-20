import Foundation
import ServerAPI
import Testing

@testable import Upload

private let now = Date(timeIntervalSince1970: 1_750_000_000)

@Suite struct SoundJourneyTests {
    private func journey(
        pages: UInt64? = 0, pendant: Duration? = nil, phone: Duration = .zero, isPhoneUnknown: Bool = false,
        wordless: LatestTurns.Wordless? = .init(), isPaired: Bool = true, isComputerAway: Bool = false
    ) -> SoundJourney {
        SoundJourney(
            held: NotOnTheMac(
                pendantPages: pages, pendantDuration: pendant, phoneDuration: phone, isPhoneUnknown: isPhoneUnknown),
            wordless: wordless, isPaired: isPaired, isComputerAway: isComputerAway, now: now)
    }

    @Test func coolingWithSpeechWaitingExplainsThePause() {
        let paused = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 0, pendantDuration: nil, phoneDuration: .seconds(480), isPhoneUnknown: false),
            wordless: .init(), isPaired: true, isComputerAway: false, now: now, cooling: true)
        #expect(paused.standing == .cooling)
    }

    @Test func successfulReleaseKeepsTheNextStageVisible() {
        func after(_ phone: Duration, unknown: Bool = false, failed: Bool = false) -> SoundJourney.Standing {
            SoundJourney(
                held: NotOnTheMac(
                    pendantPages: nil, pendantDuration: nil, phoneDuration: phone, isPhoneUnknown: unknown),
                wordless: .init(), isPaired: true, isComputerAway: false, now: now,
                isPendantWaiting: true, betweenSyncs: true, uploadFailed: failed
            ).standing
        }
        #expect(after(.zero) == .betweenSyncs)
        #expect(after(.zero, unknown: true) == .preparingUpload)
        #expect(after(.seconds(2)) == .leavingPhone)
        #expect(after(.seconds(8), failed: true) == .uploadFailed)
    }

    @Test func interruptedSyncHasABacklogWithoutMotion() {
        let paused = SoundJourney(
            held: NotOnTheMac(
                pendantPages: 80, pendantDuration: .seconds(60), phoneDuration: .zero, isPhoneUnknown: false),
            wordless: .init(), isPaired: true, isComputerAway: false, now: now, isPendantWaiting: true)
        #expect(paused.holding(.pendant) == .some(.seconds(60)))
        #expect(paused.standing == .waitingForSync && !paused.isMoving(from: .pendant))
    }

    @Test func nothingHeldAnywhereIsCaughtUp() {
        #expect(journey().standing == .caughtUp)
        #expect(SoundJourney.Place.allCases.allSatisfy { journey().holding($0) == .nothing })
    }

    @Test func theFirstPlaceHoldingSoundIsTheOneSaid() {
        let all = journey(
            pages: 900, pendant: .seconds(720), phone: .seconds(60), wordless: .init(queuedSeconds: 90))
        #expect(all.standing == .leavingPendant && all.isMoving(from: .pendant) && !all.isMoving(from: .phone))
        #expect(journey(phone: .seconds(60), wordless: .init(queuedSeconds: 90)).standing == .leavingPhone)
        #expect(journey(wordless: .init(queuedSeconds: 90)).standing == .gettingWords)
    }

    @Test func thePassageBeingSpokenIsNoBacklog() {
        let live = journey(
            pages: 3, pendant: .seconds(2), phone: .seconds(4), wordless: .init(gatheringSeconds: 5))
        #expect(live.standing == .caughtUp)
    }

    @Test func pagesNotMeasuredYetAreStillHeld() {
        #expect(journey(pages: 3).holding(.pendant) == .some(nil))
    }

    @Test func whatOnlyTheOwnerCanFixIsSaidBeforeAnyBacklog() {
        #expect(journey(pages: 900, isPaired: false, isComputerAway: true).standing == .notPaired)
        #expect(journey(pages: 900, isComputerAway: true).standing == .computerAway)
        #expect(journey(pages: 900, wordless: .init(blockedBy: .transcriptionOff)).standing == .transcriptionOff)
    }

    @Test func soundWaitingOnTheMacSaysSo() {
        #expect(journey(wordless: .init(queuedSeconds: 90, blockedBy: .macAway)).standing == .waitsForMac)
    }

    @Test func wordsLateForAnyReasonAreSaid() {
        let old = now - 11 * 60
        #expect(
            journey(pages: 900, wordless: .init(queuedSeconds: 90, waitingSince: old)).standing
                == .wordsLate(since: old))
        #expect(
            journey(wordless: .init(queuedSeconds: 90, waitingSince: now - 60)).standing == .gettingWords)
        #expect(journey(wordless: .init(blockedBy: .unknown)).standing == .wordsLate(since: nil))
    }

    @Test func speechGivenUpOnIsNeverSaidAsCaughtUp() {
        #expect(journey(wordless: .init(gaveUpSeconds: 360)).standing == .gaveUp(.seconds(360)))
    }

    @Test func nothingUnknownIsSaidAsFine() {
        #expect(journey(pages: nil).standing == .pendantAway)
        #expect(journey(isPhoneUnknown: true).standing == .checking)
        #expect(journey(wordless: nil).standing == .checking)
        #expect(journey(isComputerAway: true).holding(.computer) == .unknown)
    }
}
