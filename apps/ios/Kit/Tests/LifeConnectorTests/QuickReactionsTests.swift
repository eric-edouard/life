@testable import LifeWire
import Testing

@Test func aChatThatTakesOnlySomeShowsThoseAndNoMore() {
    let quick = ChatTakes.Reactions.only(["👍", "❤️", "😂"]).quick(mostUsed: ["🔥"], mine: nil)
    #expect(quick == QuickReactions(keys: ["👍", "❤️", "😂"], hasMore: false))
}

@Test func aChatThatTakesNoneHasNoBar() {
    #expect(ChatTakes.Reactions.none.quick(mostUsed: ["🔥"], mine: nil) == nil)
    #expect(ChatTakes.Reactions.only([]).quick(mostUsed: [], mine: nil) == nil)
}

@Test func anyEmojiShowsHisSixMostUsedFilledFromTheDefaultsWithMore() {
    let quick = ChatTakes.Reactions.any.quick(mostUsed: ["🔥", "👍", "🔥"], mine: nil)
    #expect(quick?.keys == ["🔥", "👍", "❤️", "😂", "😮", "😢"])
    #expect(quick?.hasMore == true)
    #expect(ChatTakes.Reactions.any.quick(mostUsed: [], mine: nil)?.keys == QuickReactions.defaults)
}

@Test func hisReactionAlwaysShowsSoATapCanTakeItBack() {
    let mostUsed = ["😀", "😃", "😄", "😁", "😆", "😅", "🤣"]
    #expect(ChatTakes.Reactions.any.quick(mostUsed: mostUsed, mine: "🦊")?.keys == ["😀", "😃", "😄", "😁", "😆", "🦊"])
    #expect(ChatTakes.Reactions.any.quick(mostUsed: mostUsed, mine: "😃")?.keys == Array(mostUsed.prefix(6)))
    // Only some: his reaction shows as the network gives it, even when no longer offered.
    #expect(ChatTakes.Reactions.only(["👍"]).quick(mostUsed: [], mine: "❤️")?.keys == ["👍", "❤️"])
}

@Test func sharedReactionLabelsMatchAcrossPhoneAndMac() {
    #expect(QuickReactions.reactionsLabel == "Reactions")
    #expect(QuickReactions.moreLabel == "More reactions")
    #expect(QuickReactions.removeLabel(for: "👍") == "Remove your 👍")
    #expect(QuickReactions.reactLabel(for: "❤️") == "React with ❤️")
}
