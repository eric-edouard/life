@testable import LifeWire
import Foundation
import Testing
import Wire

private func decodeVoice(_ json: String) throws -> RequestForOwner {
    try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

/// SHARED-RULES §10: voice copy, cream choice, reach line, and media removal note key strictly on wire option IDs
/// (`is-them`, `this-is`, `not-anyone-i-know`, `media`, `not-relevant`), never on option label text.
@Test func voiceRulesKeyOnOptionIdsAndNeverLabels() throws {
    let guessed = try decodeVoice(
        """
        {
          "ref": "voice:v1",
          "cardVersion": "0000000000000001",
          "group": "voice",
          "title": "Is this Nina?",
          "question": "Is this Nina?",
          "asker": "Life",
          "subject": "person:nina",
          "conversations": 3,
          "clips": [
            { "at": "2026-12-18T10:00:00Z", "text": "Not yet, I’ll call them in the morning", "conversation": "Dinner at Paul’s" }
          ],
          "likelyPeople": [
            { "ref": "person:nina", "name": "Nina", "kind": "person" }
          ],
          "options": [
            { "id": "is-them", "label": "Opaque 1" },
            { "id": "this-is", "label": "Opaque 2", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "Opaque 3" },
            { "id": "media", "label": "Opaque 4" },
            { "id": "not-relevant", "label": "Opaque 5" }
          ],
          "links": []
        }
        """
    )
    #expect(guessed.voiceGuessedOption?.id == RequestForOwner.VoiceOptionID.isThem)
    #expect(guessed.voiceDisplayLabel(for: guessed.options[0], isPrimary: true) == "Yes, it’s Nina")
    #expect(guessed.voiceDisplayLabel(for: guessed.options[1], isPrimary: false) == "Someone else")
    #expect(guessed.voiceDisplayLabel(for: guessed.options[2], isPrimary: false) == "A stranger")
    #expect(guessed.voiceDisplayLabel(for: guessed.options[3], isPrimary: false) == "TV or video")
    #expect(guessed.voiceDisplayLabel(for: guessed.options[4], isPrimary: false) == "Don’t ask again")
    #expect(guessed.voiceConversationCountLine == "3 conversations")

    // Owner guess uses "Yes, it’s me" and singular "1 conversation".
    let guessedOwner = try decodeVoice(
        """
        {
          "ref": "voice:v_me",
          "cardVersion": "0000000000000002",
          "group": "voice",
          "title": "Is this you?",
          "question": "Is this you?",
          "asker": "Life",
          "subject": "person:me",
          "conversations": 1,
          "clips": [],
          "likelyPeople": [
            { "ref": "person:me", "name": "Me", "kind": "person" }
          ],
          "options": [
            { "id": "is-them", "label": "Opaque" },
            { "id": "this-is", "label": "Opaque", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "Opaque" },
            { "id": "media", "label": "Opaque" },
            { "id": "not-relevant", "label": "Opaque" }
          ],
          "links": []
        }
        """
    )
    #expect(guessedOwner.voiceDisplayLabel(for: guessedOwner.options[0], isPrimary: true) == "Yes, it’s me")
    #expect(guessedOwner.voiceConversationCountLine == "1 conversation")
}

/// SHARED-RULES §3 & §10: an unguessed voice ("Who is this?") has no cream pill, hides its reach line when
/// `conversations` is absent, and still keeps the transcript and "TV or video" removal note visible.
@Test func unguessedAndSureMediaVoicesFollowRule10() throws {
    let unguessed = try decodeVoice(
        """
        {
          "ref": "voice:v2",
          "cardVersion": "0000000000000003",
          "group": "voice",
          "title": "Who is this?",
          "question": "Who is this?",
          "asker": "Life",
          "conversations": 2,
          "clips": [
            { "at": "2026-12-18T11:10:00Z", "text": "I can send the samples on Monday", "conversation": "At the workshop" }
          ],
          "likelyPeople": [
            { "ref": "person:clara", "name": "Clara", "kind": "person" }
          ],
          "options": [
            { "id": "this-is", "label": "Someone else…", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "A stranger" },
            { "id": "media", "label": "TV or video" },
            { "id": "not-relevant", "label": "Don’t ask again" }
          ],
          "links": []
        }
        """
    )
    #expect(unguessed.voiceGuessedOption == nil)
    #expect(unguessed.voiceConversationCountLine == "2 conversations")
    // Transcript stays available even when no audio attachment is present (silent reading).
    let silentSource = ReadAlongSource(try #require(unguessed.latestVoiceClip))
    #expect(silentSource.audio == nil)
    #expect(silentSource.text == "I can send the samples on Monday")

    // Missing `conversations` keeps the count hidden rather than inventing one.
    let noCount = try decodeVoice(
        """
        {
          "ref": "voice:v3",
          "cardVersion": "0000000000000004",
          "group": "voice",
          "title": "Who is this?",
          "question": "Who is this?",
          "asker": "Life",
          "clips": [],
          "likelyPeople": [],
          "options": [
            { "id": "this-is", "label": "Someone else…", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "A stranger" },
            { "id": "media", "label": "TV or video" },
            { "id": "not-relevant", "label": "Don’t ask again" }
          ],
          "links": []
        }
        """
    )
    #expect(noCount.voiceConversationCountLine == nil)

    // Sure TV or video puts `media` first as the cream answer.
    let sureMedia = try decodeVoice(
        """
        {
          "ref": "voice:v4",
          "cardVersion": "0000000000000005",
          "group": "voice",
          "title": "Is this TV or video?",
          "question": "Is this TV or video?",
          "asker": "Life",
          "conversations": 1,
          "clips": [
            { "at": "2026-12-18T21:40:00Z", "text": "And after the break, the weather for the weekend", "conversation": "At home" }
          ],
          "likelyPeople": [],
          "options": [
            { "id": "media", "label": "Opaque media" },
            { "id": "this-is", "label": "Opaque else", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "Opaque stranger" },
            { "id": "not-relevant", "label": "Opaque skip" }
          ],
          "links": []
        }
        """
    )
    #expect(sureMedia.voiceGuessedOption?.id == RequestForOwner.VoiceOptionID.media)
    #expect(sureMedia.voiceDisplayLabel(for: sureMedia.options[0], isPrimary: true) == "Yes, TV or video")
    #expect(sureMedia.voiceConversationCountLine == "1 conversation")
}

@Test func voiceClipPrecedingLineDecodesAndSurvivesTrimAndReadAlong() throws {
    let ask = try decodeVoice(
        """
        {
          "ref": "voice:v5",
          "cardVersion": "0000000000000006",
          "group": "voice",
          "title": "Is this Nina?",
          "question": "Is this Nina?",
          "asker": "Life",
          "clips": [
            {
              "at": "2026-12-18T20:22:00Z",
              "text": "Not yet, I’ll call them in the morning before they open the workshop so everything is ready in time for the afternoon delivery.",
              "conversation": "Dinner at Paul’s",
              "before": { "by": "Paul", "text": "Nina, did you tell them?" }
            },
            {
              "at": "2026-12-17T10:00:00Z",
              "text": "Sounds good to me.",
              "conversation": "At the studio"
            }
          ],
          "likelyPeople": [],
          "options": [],
          "links": []
        }
        """
    )
    let first = try #require(ask.clips.first)
    let expected = RequestForOwner.Clip.Before(by: "Paul", text: "Nina, did you tell them?")
    #expect(first.before == expected)
    let trimmed = first.trimmed(to: 60)
    #expect(trimmed.before == expected)
    #expect(ReadAlongSource(trimmed).before == expected)
    #expect(ask.clips[1].before == nil)
    #expect(ReadAlongSource(ask.clips[1]).before == nil)
}

@Test func voiceLatestClipIndexAndUnguessedReason() throws {
    // Clips ordered oldest-first: latestVoiceClipIndex must point to index 1.
    let guessed = try decodeVoice(
        """
        {
          "ref": "voice:v6",
          "cardVersion": "0000000000000007",
          "group": "voice",
          "title": "Is this Nina?",
          "question": "Is this Nina?",
          "asker": "Life",
          "subject": "person:nina",
          "clips": [
            { "at": "2026-12-17T10:00:00Z", "text": "Older clip.", "conversation": "Earlier" },
            { "at": "2026-12-18T20:22:00Z", "text": "Newer clip.", "conversation": "Dinner at Paul’s" }
          ],
          "likelyPeople": [
            { "ref": "person:nina", "name": "Nina", "kind": "person" }
          ],
          "voiceGuesses": [
            { "person": { "ref": "person:nina", "name": "Nina", "kind": "person" }, "why": "Paul says her name just before" }
          ],
          "options": [
            { "id": "is-them", "label": "Yes" },
            { "id": "not-anyone-i-know", "label": "A stranger" },
            { "id": "media", "label": "TV or video" },
            { "id": "not-relevant", "label": "Don’t ask again" }
          ],
          "links": []
        }
        """
    )
    #expect(guessed.latestVoiceClipIndex == 1)
    #expect(guessed.latestVoiceClip?.text == "Newer clip.")
    #expect(guessed.voiceGuessReason == "Paul says her name just before")

    // Unguessed voice carrying stale/non-selected voiceGuesses must still show no reason line.
    let unguessed = try decodeVoice(
        """
        {
          "ref": "voice:v7",
          "cardVersion": "0000000000000008",
          "group": "voice",
          "title": "Who is this?",
          "question": "Who is this?",
          "asker": "Life",
          "subject": null,
          "clips": [
            { "at": "2026-12-18T11:00:00Z", "text": "Can we move Monday?", "conversation": "Workshop" }
          ],
          "likelyPeople": [
            { "ref": "person:clara", "name": "Clara", "kind": "person" }
          ],
          "voiceGuesses": [
            { "person": { "ref": "person:clara", "name": "Clara", "kind": "person" }, "why": "Should not show without a guess" }
          ],
          "options": [
            { "id": "this-is", "label": "Someone else", "takes": "person or name" },
            { "id": "not-anyone-i-know", "label": "A stranger" }
          ],
          "links": []
        }
        """
    )
    #expect(unguessed.suggestedParty == nil)
    #expect(unguessed.voiceGuessReason == nil)
}
