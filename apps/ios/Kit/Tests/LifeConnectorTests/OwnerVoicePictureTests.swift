import ServerAPI
import Testing

private func status(_ state: OwnerVoiceState, _ samples: Int? = nil, takesRecordings: Bool? = nil) -> OwnerVoiceStatus {
    OwnerVoiceStatus(state: state, exemplars: samples, takesRecordings: takesRecordings)
}

@Test func theVoicePageSaysOnlyWhatTheComputerSaid() {
    typealias Words = VoiceRecognitionWords
    #expect(Words.subtitle(status(.ready, 24)) == "Life knows your voice, from 24 samples.")
    #expect(Words.subtitle(status(.ready)) == "Life knows your voice.")
    #expect(Words.subtitle(status(.ready, 1)) == "Life knows your voice, from 1 sample.")
    #expect(Words.subtitle(status(.needed, 0)) == "Life doesn’t know your voice yet.")
    for unsaid in [nil, status(.busy, 0), status(.unavailable, 0), status(.unknown)] {
        #expect(Words.subtitle(unsaid) == "Life can’t tell yet if it knows your voice.")
        #expect(Words.standing(unsaid, hasLooked: true).title == "Unknown")
        // The server sends 0 with these states: never a count.
        #expect(unsaid?.samples == nil)
    }
    #expect(Words.subtitle(nil, isReading: true) == "Does Life know your voice?")
}

@Test func noSamplesIsOneInvitingLine() {
    let none = VoiceRecognitionWords.standing(status(.needed, 0), hasLooked: true)
    #expect(none.title == "Read a few lines, and Life knows you" && none.detail == nil)
    let known = VoiceRecognitionWords.standing(status(.ready, 24), hasLooked: true)
    #expect(known.title == "24 samples" && known.detail == "Nothing left to check")
    // Clips that couldn't be read are not "nothing left".
    #expect(VoiceRecognitionWords.standing(status(.ready, 24), hasLooked: false).detail == nil)
    // One sample is a known voice, here as on Hey Life's page.
    #expect(status(.ready, 1).isConfirmed == true)
}

@Test func aSavedSampleNeverSaysMoreThanTheComputer() {
    #expect(VoiceRecognitionWords.saved(status(.ready, 24)).title == "Life knows your voice")
    let first = VoiceRecognitionWords.saved(status(.ready, 1))
    #expect(first.title == "Your sample is saved" && first.detail == "2 more and Life knows your voice.")
}

@Test(arguments: [0, 1, 3, 24, 55, 72, 73, 240, 900]) func theRaysHoldEverySampleAndNoMore(samples: Int) {
    let drawn = Double(samples)
    let rays = (0..<Int(VoiceRays.count(for: drawn))).map { VoiceRays.samples(at: $0, drawn: drawn) }
    #expect(rays.reduce(0, +) == drawn)
    #expect(rays.count == min(max(samples, 24), 72))
}

@Test func aNewSampleGrowsOneRay() {
    #expect(VoiceRays.samples(at: 24, drawn: 24.5) == 0.5 && VoiceRays.samples(at: 23, drawn: 24.5) == 1)
    // Past the full ring, the 73rd sample lengthens the first ray, and each lap adds less.
    #expect(VoiceRays.samples(at: 0, drawn: 72.25) == 1.25 && VoiceRays.samples(at: 1, drawn: 72.25) == 1)
    #expect(VoiceRays.growth(samples: 1) == 0)
    #expect(VoiceRays.growth(samples: 2) > VoiceRays.growth(samples: 1.5))
    #expect(VoiceRays.growth(samples: 50) < 1)
}

@Test func theRaysFollowTheSoundInItsOwnTime() {
    var heard = SoundTrace()
    heard.hear(0.2, at: 0)
    // A sample that came late fills the time it missed, so the trace never runs behind the audio.
    heard.hear(0.8, at: 0.6)
    #expect(heard.level(at: 0) == 0.2 && heard.level(at: 0.6) == 0.8)
    #expect(heard.level(at: 0.3) == 0.8)
    #expect(heard.level(at: -0.1) == 0 && heard.level(at: 5) == 0)
    // The top of the ring is now; both sides hear it later, alike.
    #expect(heard.level(at: 0.6, turn: 0) == 0.8)
    #expect(heard.level(at: 0.6, turn: 0.25) == heard.level(at: 0.6, turn: 0.75))
    #expect(heard.level(at: 0.6, turn: 0.5) == 0)
}

@Test func aClipIsLoudWhileAWordIsSaid() {
    let clip = SoundTrace(words: [[0, 600, 3], [1200, 1800, 4], [9, 9, 0], [5]])
    #expect(clip.level(at: 0.3) > 0.9 && clip.level(at: 1.5) > 0.9)
    #expect(clip.level(at: 0.9) < 0.05 && clip.level(at: 3) == 0)
}

@Test func theCountdownEndsBeforeHeMayStop() {
    #expect(VoiceSampleLength.line(after: 0) == "Listening, 10 seconds to go")
    #expect(VoiceSampleLength.line(after: 9.2) == "Listening, 1 second to go")
    #expect(VoiceSampleLength.line(after: 10) == "Listening. Stop when you like.")
}

@Test func theLinesReadAloudLightInOrderAndFitTheRecording() {
    let lines = VoiceRecognitionWords.lines
    #expect(VoiceReadAlong.split(lines, after: -1).read.isEmpty)
    #expect(VoiceReadAlong.split(lines, after: 0).ahead == lines)
    #expect(VoiceReadAlong.split(lines, after: 60).read == lines)
    #expect(VoiceReadAlong.split(lines, after: 60).ahead.isEmpty)
    for second in stride(from: 0.0, through: 20, by: 0.5) {
        let (read, ahead) = VoiceReadAlong.split(lines, after: second)
        #expect(read + ahead == lines)
    }
    // Read calmly, it is long enough for his computer and done before the recording stops by itself.
    #expect(VoiceReadAlong.length(of: lines) > VoiceSampleLength.enough)
    #expect(VoiceReadAlong.length(of: lines) < VoiceSampleLength.most - 2)
}
