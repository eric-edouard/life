import Foundation
import ServerAPI
import Testing

@Suite struct LatestTurnsTests {
    private func lines(_ turns: [(LatestTurns.Speaker, String)]) -> [LatestTurns.Turn] {
        LatestTurns.Passage(
            jobId: "j", startAt: .now, voices: .done,
            turns: turns.enumerated().map { .init(turnIndex: $0, text: $1.1, speaker: $1.0) }
        ).lines
    }
    private let nadia = LatestTurns.Speaker(.recognized, voice: "n", name: "Nadia", match: 0.8)

    @Test func whatOneVoiceSaysInARowIsOneLine() {
        let read = lines([(nadia, "So."), (nadia, "Nine."), (.init(.unmatched, voice: "x"), "Okay."), (nadia, "Good.")])
        #expect(read.map(\.text) == ["So. Nine.", "Okay.", "Good."])
        #expect(read.map(\.id) == [0, 2, 3])
    }

    @Test func punctuationStaysWithItsVoiceAndNeverMakesARow() {
        let other = LatestTurns.Speaker(.unmatched, voice: "x")
        let read = lines([
            (other, "…"), (nadia, "À Lyon"), (nadia, " ? "), (other, "."),
            (nadia, "No"), (nadia, ","), (nadia, "Lisbon"), (nadia, "!"), (other, "👍"),
        ])
        #expect(read.map(\.text) == ["À Lyon?", "No, Lisbon!", "👍"])
        #expect(read.map(\.id) == [1, 4, 8])
        #expect(lines([(nadia, " "), (other, "。")]).isEmpty)
    }

    @Test func similarityDoesNotPromoteAGuessOrBecomeAConfidencePercentage() {
        var guess = LatestTurns.Speaker(.guess, voice: "n", name: "Nadia", match: 0.99)
        #expect(guess.displayName == "Maybe Nadia")
        guess.isOwner = true
        #expect(guess.displayName == "Maybe you")
        guess.state = .pending
        #expect(guess.displayName == nil)
        #expect(nadia.displayName == "Nadia")
    }

    @Test func twoUnnamedVoicesStayApart() {
        #expect(lines([(.init(.unmatched, voice: "x"), "Hi."), (.init(.unmatched, voice: "y"), "Hi.")]).count == 2)
    }
}
