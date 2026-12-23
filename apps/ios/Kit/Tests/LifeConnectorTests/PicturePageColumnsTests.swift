import CoreGraphics
import LifeNavigation
import Testing

@Test func aPicturePageGivesThePictureTheWiderColumn() {
    let open = PicturePageColumns.widths(in: 744, gap: 32, choicesMin: 320)
    #expect(open.picture > open.choices)
    #expect(open.choices >= 320)
    #expect(open.picture + open.choices + 32 == 744)
    // Too narrow for a phone's width of choices: even columns.
    let narrow = PicturePageColumns.widths(in: 600, gap: 32, choicesMin: 320)
    #expect(narrow.picture == narrow.choices)
}

@Test func bothColumnsShareOneMiddle() {
    let tops = PicturePageColumns.tops(header: 80, picture: 300, choices: 200, in: 680)
    #expect(tops.picture + 150 == tops.choices + 100)
    #expect(tops.height == 680)
}

@Test func aColumnTallerThanTheScreenStartsAtItsTopAndScrolls() {
    let choices = PicturePageColumns.tops(header: 80, picture: 300, choices: 900, in: 680)
    #expect(choices.choices == 0)
    #expect(choices.height == 900)
    let picture = PicturePageColumns.tops(header: 80, picture: 700, choices: 100, in: 680)
    #expect(picture.picture == 80)
    #expect(picture.height == 780)
}

@Test func tallChoicesStayOnTheScreenBesideALowMiddle() {
    // Centred on the picture they would end under the ask field.
    let tops = PicturePageColumns.tops(header: 120, picture: 300, choices: 640, in: 680)
    #expect(tops.choices == 40)
    #expect(tops.height == 680)
}
