import LifeWire
import Testing

/// Regression case `chat-notification-old-pairing-silent`: a reply or a mute from a notification that came before he paired
/// again did nothing and said nothing.
@Suite("A chat notification's button, after the pairing changed")
struct ChatNotificationRefusalTests {
    private typealias Notification = ChatMessageNotification

    @Test func aReplySaysItWasNotSentAndGivesHisWordsBack() throws {
        let said = try #require(Notification.refused(Notification.replyActionID, typed: " On my way ", isPaired: true))
        #expect(said.title == "Not sent")
        #expect(said.body.contains("paired again") && said.body.hasSuffix("You wrote: “On my way”"))
    }

    @Test func aMissingPairingIsNotCalledANewOne() throws {
        let said = try #require(Notification.refused(Notification.replyActionID, typed: "On my way", isPaired: false))
        #expect(!said.body.contains("paired again") && said.body.contains("On my way"))
    }

    @Test func aPairingThatChangesDuringTheSendSaysNotSentOnlyWhenProven() throws {
        func failed(mayHaveHappened: Bool) -> ActionState<ActionProof> {
            .failed(ActionFailure(reason: "Made up", retry: .no, mayHaveHappened: mayHaveHappened), steps: [])
        }
        let cases: [(ActionState<ActionProof>, String)] = [
            (failed(mayHaveHappened: false), "Not sent"),
            (failed(mayHaveHappened: true), "May have gone"),
            // What the store returns when another pairing begins under a running send.
            (.idle, "May have gone"),
        ]
        for (ended, title) in cases {
            let said = try #require(Notification.endedElsewhere(ended, typed: "On my way", isPaired: true))
            #expect(said.title == title)
            #expect(said.body.contains("pair") && said.body.hasSuffix("You wrote: “On my way”"))
            #expect(said.body.contains("before sending again") == (title == "May have gone"))
        }
    }

    @Test func muteAndUnmuteSayTheyChangedNothing() {
        #expect(Notification.refused(Notification.muteActionID, typed: nil, isPaired: true)?.title == "Couldn’t mute")
        #expect(
            Notification.refused(Notification.unmuteActionID, typed: nil, isPaired: true)?.title == "Couldn’t unmute")
    }

    @Test func whatLosesNothingSaysNothing() {
        #expect(Notification.refused(Notification.replyActionID, typed: " ", isPaired: true) == nil)
        #expect(Notification.refused(Notification.markReadActionID, typed: nil, isPaired: true) == nil)
    }
}
