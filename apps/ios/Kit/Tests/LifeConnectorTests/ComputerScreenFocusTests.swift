import CoreGraphics
import Foundation
import LifeTransport
import LifeWire
import Testing
import Wire

private typealias Focus = RequestForOwner.Option.ComputerFocus

private let see = #"{"id":"see","label":"See my computer","showsComputer":true}"#
private let done = #"{"id":"done","label":"Done"}"#

private func card(options: String, extra: String = "") throws -> RequestForOwner {
    let json =
        #"{"ref":"dec_computer00001","cardVersion":"0000000000000000","group":"agent question","title":"Solve the check","question":"The site asks if you are human.","asker":"agt_1","options":[\#(options)],"clips":[],"likelyPeople":[],"links":[]\#(extra)}"#
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

private func item(_ card: RequestForOwner) -> RequestThreadItem { RequestThreadItem(requestForOwner: card) }

// MARK: What the option frames

@Test func aFocusDecodesAndIsKeptOnlyInsideTheScreen() throws {
    func option(_ focus: String) -> String {
        #"{"id":"see","label":"See my computer","showsComputer":true,"computerFocus":\#(focus)},\#(done)"#
    }
    let framed = try card(options: option(#"{"x":0.25,"y":0.5,"width":0.2,"height":0.1}"#))
    #expect(framed.options[0].computerFocus == Focus(x: 0.25, y: 0.5, width: 0.2, height: 0.1))
    #expect(ComputerScreenPresentation(card: framed).focus == framed.options[0].computerFocus)
    let whole = try card(options: "\(see),\(done)")
    #expect(whole.options[0].computerFocus == nil)
    #expect(ComputerScreenPresentation(card: whole).focus == nil)
    for outside in [
        #"{"x":0.9,"y":0,"width":0.2,"height":0.1}"#, #"{"x":-0.1,"y":0,"width":0.2,"height":0.1}"#,
        #"{"x":0,"y":0,"width":0,"height":0.1}"#, #"{"x":0,"y":0.95,"width":0.2,"height":0.1}"#,
    ] {
        let bad = try card(options: option(outside))
        #expect(bad.options[0].computerFocus?.isValid == false)
        #expect(ComputerScreenPresentation(card: bad).focus == nil)
    }
    #expect(Focus(x: 0, y: 0, width: 1, height: 1).isValid)
    #expect(!Focus(x: .nan, y: 0, width: 1, height: 1).isValid)
}

// MARK: Zoom and offset

private let page = CGSize(width: 400, height: 800)
/// A 16:10 display fitted to the page's width.
private let picture = CGSize(width: 400, height: 250)

private func framing(_ focus: Focus, content: CGSize = picture, bars: ComputerScreenFocusTransform.Bars = .init())
    -> ComputerScreenFocusTransform
{
    .init(focus: focus, contentSize: content, viewportSize: page, minZoom: 1, maxZoom: 12, bars: bars)
}

@Test func aFocusFillsThePageWithItsCentreInTheMiddle() {
    let framed = framing(Focus(x: 0.4, y: 0.4, width: 0.2, height: 0.2))
    #expect(abs(framed.zoomScale - 5) < 0.001)
    #expect(abs(framed.contentOffset.x - 800) < 0.001)
    #expect(abs(framed.contentOffset.y - 225) < 0.001)
}

@Test func aTinyFocusStopsAtTwelveTimes() {
    #expect(framing(Focus(x: 0.5, y: 0.5, width: 0.01, height: 0.01)).zoomScale == 12)
}

@Test func aFocusInACornerStopsAtThePicturesEdges() {
    let first = framing(Focus(x: 0, y: 0, width: 0.05, height: 0.05))
    #expect(first.contentOffset == .zero)
    let last = framing(Focus(x: 0.95, y: 0.95, width: 0.05, height: 0.05))
    #expect(abs(last.contentOffset.x - (400 * last.zoomScale - 400)) < 0.001)
    #expect(abs(last.contentOffset.y - (250 * last.zoomScale - 800)) < 0.001)
}

@Test func aFocusNeverSitsUnderTheBars() {
    let bars = ComputerScreenFocusTransform.Bars(top: 100, bottom: 200)
    let focus = Focus(x: 0, y: 0, width: 0.1, height: 0.4)
    let framed = framing(focus, bars: bars)
    // 500 pt left between the bars for 40% of a 250 pt picture.
    #expect(abs(framed.zoomScale - 5) < 0.001)
    let top = -framed.contentOffset.y
    #expect(top >= 99.999)
    #expect(top + focus.height * picture.height * framed.zoomScale <= 600.001)
}

@Test func nothingToMeasureFramesNothing() {
    let focus = Focus(x: 0.4, y: 0.4, width: 0.2, height: 0.2)
    let empty = framing(focus, content: .zero)
    #expect(empty.zoomScale == 1 && empty.contentOffset == .zero)
    let noPage = ComputerScreenFocusTransform(
        focus: focus, contentSize: picture, viewportSize: .zero, minZoom: 1, maxZoom: 12)
    #expect(noPage.zoomScale == 1 && noPage.contentOffset == .zero)
    let invalid = framing(Focus(x: 0.9, y: 0, width: 0.5, height: 0.5))
    #expect(invalid.zoomScale == 1 && invalid.contentOffset == .zero)
}

@Test func aNudgeIsNotAway() {
    let framed = framing(Focus(x: 0.4, y: 0.4, width: 0.2, height: 0.2))
    let offset = framed.contentOffset
    #expect(framed.isNear(zoomScale: 5.2, contentOffset: CGPoint(x: offset.x + 10, y: offset.y), viewportSize: page))
    #expect(!framed.isNear(zoomScale: 5, contentOffset: CGPoint(x: offset.x + 90, y: offset.y), viewportSize: page))
    #expect(!framed.isNear(zoomScale: 2, contentOffset: offset, viewportSize: page))
}

/// Another display, or the phone-sized screen, lets go of the card's part for the rest of the view.
@MainActor @Test func anotherDisplayLetsGoOfTheFocus() throws {
    func screen(_ display: Int, isPhone: Bool = false) throws -> ComputerScreen.Screen {
        let json =
            #"{"canControl":true,"display":\#(display),"displays":[],"height":1200,"isPhoneScreen":\#(isPhone),"width":1920}"#
        return try JSONDecoder().decode(ComputerScreen.Screen.self, from: Data(json.utf8))
    }
    let rect = Focus(x: 0.4, y: 0.4, width: 0.2, height: 0.2)
    let (first, second) = (try screen(1), try screen(2))
    let focus = ComputerScreenFocus(rect)
    #expect(focus.target(on: first) == rect)
    focus.saw(first)
    #expect(focus.target(on: first) == rect)
    #expect(focus.target(on: second) == nil)
    focus.saw(second)
    focus.saw(first)
    #expect(focus.target(on: first) == nil)

    let phone = ComputerScreenFocus(rect)
    phone.saw(try screen(1, isPhone: true))
    #expect(phone.target(on: first) == nil)
}

// MARK: Straight to the screen

@Test func aCardAllOnTheComputerOpensItsScreen() throws {
    let plain = item(try card(options: "\(see),\(done)"))
    let opened = try #require(plain.computerScreen(isOutOfReach: false))
    #expect(opened.cardRef == "dec_computer00001")
    #expect(opened.title == "Solve the check")
    #expect(opened.doneOptionId == "done" && opened.doneLabel == "Done")
    #expect(plain.computerScreen(isOutOfReach: true) == nil)
    let declinable = #"\#(see),\#(done),{"id":"no","label":"Not now","icon":"no"}"#
    #expect(item(try card(options: declinable)).computerScreen(isOutOfReach: false)?.doneOptionId == "done")
}

@Test func aCardThatNeedsItsPageOpensIt() throws {
    let needsPage: [(options: String, extra: String)] = [
        // Two answers to choose from, none, and nothing on the computer.
        (#"\#(see),\#(done),{"id":"other","label":"Use another site"}"#, ""),
        (see, ""), (done, ""),
        // Its only other answer is more than a word.
        (#"\#(see),{"id":"in","label":"Sign in","signsIn":true}"#, ""),
        (#"\#(see),{"id":"run","label":"Run once","runsAdmin":true}"#, ""),
        (#"\#(see),{"id":"send","label":"Send","outgoing":true}"#, ""),
        (#"\#(see),{"id":"no","label":"Not now","icon":"no"}"#, ""),
        ("\(see),\(done)", #","multiSelect":true"#),
    ]
    for (options, extra) in needsPage {
        #expect(item(try card(options: options, extra: extra)).computerScreen(isOutOfReach: false) == nil, "\(options)")
    }
}

/// Its own page still opens the screen, without a Done it could not mean.
@Test func aScreenWithoutOneAnswerHasNoDone() throws {
    let several = try card(options: #"\#(see),\#(done),{"id":"other","label":"Use another site"}"#)
    #expect(ComputerScreenPresentation(card: several, option: "see").done == nil)
}

// MARK: How the card ended

private func closed(_ withdrawn: String) throws -> RequestThreadItem {
    var json = try wireText("life/read_life_conversation_outdated.json")
    json = json.replacingOccurrences(
        of: #""withdrawn": \{[^}]*\}"#, with: #""withdrawn": \#(withdrawn)"#, options: .regularExpression)
    return try #require(JSONDecoder.wire.decode(ThreadRead.self, from: Data(json.utf8)).cards.first)
}

@Test func onlyAWithdrawalWithNothingInItsPlaceIsSolved() throws {
    let solved = try closed(#"{"why": "The check cleared", "replacedBy": null}"#)
    #expect(solved.computerScreenEnd == .solved(why: "The check cleared"))
    #expect(solved.computerScreen(isOutOfReach: false) == nil)
    let replaced = try closed(#"{"why": "A new check", "replacedBy": "dec_computer00002"}"#)
    #expect(replaced.computerScreenEnd == .elsewhere)
    #expect(try closed("null").computerScreenEnd == .expired)
}

@Test func anAnswerGivenElsewhereEndsItQuietly() throws {
    let request = try card(options: "\(see),\(done)")
    let open = item(request)
    #expect(open.computerScreenEnd == nil)
    let answered = open.answered(try #require(request.answer(request.options[1])), at: .now)
    #expect(answered.computerScreenEnd == .elsewhere)
    #expect(answered.computerScreen(isOutOfReach: false) == nil)
}

// MARK: Confirmation timing & single close

@Test func outcomeHoldLengthsAndTapGuardMatchSpec() {
    #expect(
        ComputerScreenOutcomeTiming.holdDuration(hasReason: false, isScreenReaderRunning: false)
            == .milliseconds(2000))
    #expect(
        ComputerScreenOutcomeTiming.holdDuration(hasReason: true, isScreenReaderRunning: false)
            == .milliseconds(2800))
    #expect(
        ComputerScreenOutcomeTiming.holdDuration(hasReason: false, isScreenReaderRunning: true)
            == .milliseconds(4000))
    #expect(
        ComputerScreenOutcomeTiming.holdDuration(hasReason: true, isScreenReaderRunning: true)
            == .milliseconds(4000))
    #expect(ComputerScreenOutcomeTiming.allowsTap(elapsedMs: 919) == false)
    #expect(ComputerScreenOutcomeTiming.allowsTap(elapsedMs: 920) == true)

    var gate = ComputerScreenCloseGate()
    #expect(gate.take() == true)
    #expect(gate.take() == false)
}
