import LifeWire
import Testing

@Test internal func recordingTranscriptFormatStripsModelHeaderAndFormatsSpeakers() {
    let raw = """
        Conversation 00000000-0000-8000-8000-000000000001: 693-892 of 1375
        19:28 person:ana: See you Friday
        19:28 person:me: Sure.
        19:29 unknown:speaker_0: Sounds good.
        19:30 person:inf_marc-dupont: On my way
        (more: fetch 00000000-0000-8000-8000-000000000001 --from 892)
        """
    let turns = RecordingTranscriptFormat.turns(from: raw)
    #expect(
        turns
            == [
                .init(time: "19:28", speaker: "Ana", text: "See you Friday"),
                .init(time: "19:28", speaker: "You", text: "Sure."),
                .init(time: "19:29", speaker: "Someone", text: "Sounds good."),
                .init(time: "19:30", speaker: "Marc Dupont", text: "On my way"),
            ]
    )
}
