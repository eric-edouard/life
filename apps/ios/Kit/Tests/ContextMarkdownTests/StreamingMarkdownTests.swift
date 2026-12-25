import Foundation
import Testing

@testable import ContextMarkdown

private func words(_ runs: [Inline]) -> String { runs.map(\.text).joined() }

@Test func splitStreamingBlocksFreezesSettledParagraphsAndKeepsActiveTail() {
    let input = "First paragraph.\n\nSecond paragraph.\n\nThird still strea"
    let (settled, active) = ContextMarkdown.splitStreamingBlocks(input)
    #expect(settled == ["First paragraph.", "Second paragraph."])
    #expect(active == "Third still strea")
}

@Test func splitStreamingBlocksKeepsBlankLinesInsideCodeFencesTogether() {
    let input = "Intro\n\n```swift\nlet a = 1\n\nlet b = 2\n```\n\nAfter"
    let (settled, active) = ContextMarkdown.splitStreamingBlocks(input)
    #expect(settled == ["Intro", "```swift\nlet a = 1\n\nlet b = 2\n```"])
    #expect(active == "After")
}

@Test func splitStreamingBlocksKeepsQuoteAttachedToItsSourceLine() {
    let input = "> Bonjour\n\n*Ana, WhatsApp, 12 Nov*\n\nNext paragraph"
    let (settled, active) = ContextMarkdown.splitStreamingBlocks(input)
    #expect(settled == ["> Bonjour\n\n*Ana, WhatsApp, 12 Nov*"])
    #expect(active == "Next paragraph")
}

@Test func splitStreamingBlocksDoesNotFlushTrailingBlankLinesYet() {
    let (settled, active) = ContextMarkdown.splitStreamingBlocks("Only paragraph\n\n")
    #expect(settled.isEmpty)
    #expect(active == "Only paragraph\n\n")
}

@Test func healStreamingTailRendersIncompleteWebAndLifeLinksWithoutRawURLFlash() throws {
    let lifeMid = "Check [Ana's message](life:msg:whatsapp%7C155"
    let lifeBlocks = ContextMarkdown.streamingBlocks(lifeMid)
    guard case .paragraph(let lifeRuns) = try #require(lifeBlocks.first) else {
        Issue.record("expected paragraph")
        return
    }
    #expect(words(lifeRuns) == "Check Ana's message")
    #expect(lifeRuns.last?.link == .life(ref: "streaming", words: "Ana's message"))

    let webMid = "Read [the docs](https://example.com/some/lo"
    let webBlocks = ContextMarkdown.streamingBlocks(webMid)
    guard case .paragraph(let webRuns) = try #require(webBlocks.first) else {
        Issue.record("expected paragraph")
        return
    }
    #expect(words(webRuns) == "Read the docs")
    #expect(webRuns.last?.link == .web(try #require(URL(string: "https://streaming.invalid"))))
}

@Test func healStreamingTailClosesUnfinishedEmphasisAndInlineCode() throws {
    let boldBlocks = ContextMarkdown.streamingBlocks("Hello **wor")
    guard case .paragraph(let boldRuns) = try #require(boldBlocks.first) else {
        Issue.record("expected paragraph")
        return
    }
    #expect(boldRuns.last?.text == "wor")
    #expect(boldRuns.last?.isBold == true)

    let codeBlocks = ContextMarkdown.streamingBlocks("Run `bun run ch")
    guard case .paragraph(let codeRuns) = try #require(codeBlocks.first) else {
        Issue.record("expected paragraph")
        return
    }
    #expect(codeRuns.last?.text == "bun run ch")
    #expect(codeRuns.last?.isCode == true)

    // Dangling opening delimiters with no text yet shouldn't flash literal `**`, `` ` ``, or `###`.
    #expect(ContextMarkdown.healStreamingTail("Hello **") == "Hello ")
    #expect(ContextMarkdown.healStreamingTail("Run `") == "Run ")
    #expect(ContextMarkdown.healStreamingTail("Done\n###") == "Done")
}

@Test func healStreamingTailClosesOpenCodeFenceAndLeavesCodeLiteral() {
    let fenced = "```swift\nlet x = **not bold**"
    let blocks = ContextMarkdown.streamingBlocks(fenced)
    #expect(blocks == [.code("let x = **not bold**")])

    // Opening fence line with no body yet is hidden rather than flashing literal backticks.
    #expect(ContextMarkdown.streamingBlocks("```swift").isEmpty)
}

@Test func healStreamingTailPreservesBulletListsAndIntrawordUnderscores() throws {
    let list = "* first\n* second **item"
    let blocks = ContextMarkdown.streamingBlocks(list)
    guard case .list(let items) = try #require(blocks.first) else {
        Issue.record("expected list")
        return
    }
    #expect(items.count == 2)
    #expect(items[1].text.last?.isBold == true)
    #expect(items[1].text.last?.text == "item")

    #expect(ContextMarkdown.healStreamingTail("foo__bar") == "foo__bar")
}
