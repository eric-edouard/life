import CoreGraphics
import LifeNavigation
import Testing

@Test func aPicturePageKeepsTheDesignsProportionsAtAnyWidth() {
    let drawn = PicturePageColumns.widths(in: 722)
    #expect(abs(drawn.picture - 396) < 0.01)
    #expect(abs(drawn.choices - 304) < 0.01)
    let wider = PicturePageColumns.widths(in: 1_444)
    #expect(abs(wider.picture - 792) < 0.01)
    #expect(abs(wider.choices - 608) < 0.01)
}

@Test func thePictureIsCentredUnderTheTitleAndTheChoicesInTheScreen() {
    let tops = PicturePageColumns.tops(header: 80, picture: 300, choices: 200, row: 58, in: 680)
    #expect(tops.picture == 230)
    #expect(tops.choices == 240)
    #expect(tops.height == 680)
}

@Test func moreThanSevenRowsOfChoicesStartNearTheTop() {
    let seven = PicturePageColumns.tops(header: 80, picture: 300, choices: 406, row: 58, in: 680)
    #expect(seven.choices == 137)
    let eight = PicturePageColumns.tops(header: 80, picture: 300, choices: 464, row: 58, in: 680)
    #expect(eight.choices == 56)
    let long = PicturePageColumns.tops(header: 80, picture: 300, choices: 900, row: 58, in: 680)
    #expect(long.height == 956)
}

@Test func aPictureTallerThanItsRoomStartsUnderTheTitleAndScrolls() {
    let tops = PicturePageColumns.tops(header: 80, picture: 700, choices: 100, row: 58, in: 680)
    #expect(tops.picture == 80)
    #expect(tops.height == 780)
}

@Test func rowsPairOnlyWhereBothHaveRoom() {
    #expect(PicturePageColumns.pairWidth(in: 744) == 355)
    // A phone, the choices beside a picture, and the reading column of an upright Duo.
    for width: CGFloat in [353, 313, 500] { #expect(PicturePageColumns.pairWidth(in: width) == nil) }
}

@Test func choicesAloneAreCentredUntilTheyAreMany() {
    #expect(PicturePageColumns.topWithoutPicture(header: 80, choices: 200, row: 58, in: 680) == 280)
    #expect(PicturePageColumns.topWithoutPicture(header: 80, choices: 300, row: 58, in: 680) == 80)
}

@Test func aPictureStaysInViewOnlyWhenItFitsUnderItsTitle() {
    #expect(PicturePageColumns.isPictureStaying(header: 80, picture: 300, in: 680))
    #expect(PicturePageColumns.isPictureStaying(header: 80, picture: 600.5, in: 680))
    #expect(!PicturePageColumns.isPictureStaying(header: 80, picture: 602, in: 680))
    // The size it is drawn at counts, not the one it is laid out at.
    #expect(!PicturePageColumns.isPictureStaying(header: 80, picture: 450 * 1.42, in: 680))
    #expect(!PicturePageColumns.isPictureStaying(header: 80, picture: 0, in: 680))
}
