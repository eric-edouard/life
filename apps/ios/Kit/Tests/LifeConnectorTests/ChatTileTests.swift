import CoreGraphics
import LifeMessaging
import Testing

// A chat picture's tile is decided from its data alone, so a row never changes height as its picture loads.

@Test func aKnownSizeKeepsItsShapeWithinTheSide() {
    #expect(ChatTile.size(width: 4000, height: 3000, side: 260) == CGSize(width: 260, height: 195))
    #expect(ChatTile.size(width: 3000, height: 4000, side: 260) == CGSize(width: 244, height: 325))
    #expect(ChatTile.size(width: 500, height: 500, side: 260) == CGSize(width: 260, height: 260))
}

@Test func anUnknownOrBrokenSizeIsASquare() {
    let square = CGSize(width: 260, height: 260)
    #expect(ChatTile.size(width: nil, height: nil, side: 260) == square)
    #expect(ChatTile.size(width: 800, height: nil, side: 260) == square)
    #expect(ChatTile.size(width: 0, height: 600, side: 260) == square)
    #expect(ChatTile.size(width: -1, height: 600, side: 260) == square)
}

@Test func aPanoramaOrATallPictureIsHeldToTheBounds() {
    #expect(ChatTile.size(width: 10_000, height: 1000, side: 260) == CGSize(width: 260, height: 104))
    #expect(ChatTile.size(width: 1080, height: 1920, side: 260) == CGSize(width: 195, height: 325))
    #expect(ChatTile.size(width: 1000, height: 10_000, side: 260) == CGSize(width: 195, height: 325))
}
