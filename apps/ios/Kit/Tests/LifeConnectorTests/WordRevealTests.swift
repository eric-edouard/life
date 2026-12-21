import Glance
import Testing

// Which live words fade in (the composer's dictation preview, a "Hey Life" bubble): only newly heard ones; a
// recognizer's corrections change in place. Made-up phrases.

private func reveal(_ updates: String...) -> WordReveal {
    updates.reduce(nil as WordReveal?) { WordReveal(previous: $0, current: $1) }!
}

@Test func firstWordsAllFadeIn() {
    let first = reveal("remind me")
    #expect(first.steady.isEmpty)
    #expect(first.fresh == "remind me")
}

@Test func onlyNewlyHeardWordsFadeIn() {
    let grown = reveal("remind me", "remind me to call")
    #expect(grown.steady == "remind me ")
    #expect(grown.fresh == "to call")
}

@Test func correctedEarlierWordsChangeInPlace() {
    // "to" heard as "two", then corrected with nothing new: the correction stays steady.
    let corrected = reveal("remind me two", "remind me to")
    #expect(corrected.steady == "remind me to")
    #expect(!corrected.hasNewWords)
    // Punctuation and case changes are corrections too.
    let punctuated = reveal("remind me to call", "Remind me, to call.")
    #expect(!punctuated.hasNewWords)
}

@Test func retractedWordsRestoredDoNotFadeAgain() {
    let restored = reveal("remind me to call the plumber", "remind me to call", "remind me to call the plumber")
    #expect(!restored.hasNewWords)
    let beyond = reveal("remind me to call the plumber", "remind me to call", "remind me to call the plumber today")
    #expect(beyond.fresh == "today")
}

@Test func anInsertionBeforeTheLastWordKeepsItLit() {
    // "call plumber" becomes "call the plumber tomorrow": "plumber" moved right, so only what follows it is new.
    let inserted = reveal("call plumber", "call the plumber tomorrow")
    #expect(inserted.steady == "call the plumber ")
    #expect(inserted.fresh == "tomorrow")
}
