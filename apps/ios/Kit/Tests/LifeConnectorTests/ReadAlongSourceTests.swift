@testable import LifeWire
import Foundation
import Testing
import Wire

/// Regression case `voice-note-words-highlight`: a chat note lights the word `spokenIndex(at:)` gives for the player's
/// position, and a tap on word `i` seeks to `words[i][0]`.
@Test func aChatNoteLightsAndSeeksByItsWords() {
    let words: [[Int64]] = [[0, 300, 3], [400, 600, 3], [700, 800, 3], [900, 1200, 4]]
    let note = ReadAlongSource(audio: .chatFile("chat_file_1"), text: "See you at ten", words: words)
    #expect(note.start == 0)
    for millis: Int64 in [-1, 0, 350, 400, 899, 5000] {
        #expect(note.litWord(at: millis) == words.spokenIndex(at: millis))
    }
    #expect(note.litWord(at: 650) == 1)
    #expect(note.seekTime(ofWord: 2) == 0.7)
    #expect(note.seekTime(ofWord: 4) == nil)
    #expect(ReadAlongSource(audio: .chatFile("t"), text: "hi", words: nil).litWord(at: 100) == nil)
}

@Test func aCardsClipReadsAlongAsBefore() throws {
    let clip = try JSONDecoder().decode(
        RequestForOwner.Clip.self,
        from: Data(
            #"{"text":"Say hi","words":[[0,300,3],[400,600,3]],"audio":{"jobId":"00000000-0000-4000-8000-000000000001","start":2.5,"end":3.1}}"#
                .utf8))
    let source = ReadAlongSource(clip)
    #expect(source.audio == .clip(UUID(uuidString: "00000000-0000-4000-8000-000000000001")!, from: 2.5, to: 3.1))
    #expect(source.start == 2.5)
    #expect(source.words == clip.words)
    let wordsOnly = try JSONDecoder().decode(RequestForOwner.Clip.self, from: Data(#"{"text":"Only words"}"#.utf8))
    #expect(ReadAlongSource(wordsOnly).audio == nil)
}
