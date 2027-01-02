import XCTest

/// SI1: a sign-in card's Sign in opens its own form in place (never an answer by tap); the password goes to the Mac's
/// sign-in route alone, the site asks a code, the code signs him in and the card settles. Nothing goes through
/// `answer_request_for_owner`, and only the form's own fields reach the route (made-up password and code).
@MainActor final class SI1SignInFormTests: FlowTest {
    func testSignInFromTheCardsOwnForm() {
        launch("SI1")
        appears(field, "the thread")
        step(1)
        openCard()
        tap(AID.askAnswer(Self.ask, "sign-in"))
        let password = app.secureTextFields["Password"]
        appears(password, "the form's password")
        // Each step's field takes focus by itself.
        poll("the password in focus") { password.value(forKey: "hasKeyboardFocus") as? Bool == true }
        password.typeText("made-up-pass")
        XCTAssertTrue(element("signin.bringLogins").exists, "nothing saved for this site: his password app is offered")
        keep("the sign-in form")
        tap(AID.signInSubmit(Self.ask))
        let code = app.textFields["Verification code"]
        appears(code, "the code step")
        poll("the code in focus") { code.value(forKey: "hasKeyboardFocus") as? Bool == true }
        code.typeText("123456")
        keep("the code step")
        tap(AID.signInVerify(Self.ask))
        // Signed in, Life answered the card itself: its Sign in shows Done, read out with its name.
        poll("Sign in, done") { element(AID.askAnswer(Self.ask, "sign-in")).label == "Sign in, Done" }
        keep("signed in")
        goBack("the ask")
        let signIns = calls().filter { $0["signIn"] != nil }
        XCTAssertEqual(signIns.map { $0["signIn"] as? String }, ["/sign-in", "/sign-in/code"])
        XCTAssertEqual(
            signIns.map { $0["fields"] as? [String] }, [["cardVersion", "password", "ref"], ["code", "ref"]])
        XCTAssertTrue(answers().isEmpty, "no sign-in goes as an ordinary answer")
    }

    /// The site shows a CAPTCHA after the password: it is drawn on the card, his press on it goes to the computer, and
    /// the same sign-in goes on to its code.
    func testACaptchaIsSolvedOnTheCard() {
        launch("SI1")
        appears(field, "the thread")
        step(1)
        openCard()
        tap(AID.askAnswer(Self.ask, "sign-in"))
        let password = app.secureTextFields["Password"]
        appears(password, "the form's password")
        poll("the password in focus") { password.value(forKey: "hasKeyboardFocus") as? Bool == true }
        password.typeText("captcha-first")
        tap(AID.signInSubmit(Self.ask))
        let captcha = element(AID.signInCaptcha(Self.ask))
        appears(captcha, "the CAPTCHA")
        // What stands under it can be tapped, so Life's field covers none of it.
        poll("its picture, whole above Life's field") {
            captcha.frame.height > captcha.frame.width && app.buttons["Start over"].isHittable
        }
        keep("the CAPTCHA")
        captcha.tap()
        appears(app.textFields["Verification code"], "the code step, after the CAPTCHA")
        goBack("the ask")
        let presses = calls().filter { ($0["fields"] as? [String])?.contains("action") == true }
        XCTAssertEqual(presses.map { $0["signIn"] as? String }, ["/browser-turn"])
        XCTAssertEqual(calls().filter { $0["signIn"] as? String == "/sign-in" }.count, 1, "the password goes once")
        XCTAssertTrue(answers().isEmpty, "no sign-in goes as an ordinary answer")
    }

    /// SI2: a public page an agent reads shows a CAPTCHA: its picture is right on the card, whole, over the one quiet way
    /// out; his press goes to the computer and the card settles, answered by nothing of his.
    func testAPublicPagesCaptchaIsSolvedOnItsCard() {
        let ref = "dec_00000000ca9c"
        launch("SI2")
        appears(field, "the thread")
        step(1)
        openCard(ref)
        let captcha = element(AID.signInCaptcha(ref))
        appears(captcha, "the CAPTCHA")
        poll("its picture, whole above Life's field") {
            captcha.frame.height > captcha.frame.width && app.buttons["Skip this site"].isHittable
        }
        XCTAssertFalse(element(AID.askAnswer(ref, "later")).exists, "nothing to put off: the page waits only minutes")
        keep("a public page's CAPTCHA")
        captcha.tap()
        appears(text("CAPTCHA solved"), "the card, settled")
        vanishes(app.buttons["Skip this site"], "nothing left to skip")
        keep("solved")
        let looks = calls().filter { $0["signIn"] as? String == "/browser-turn" }
        XCTAssertEqual(looks.filter { ($0["fields"] as? [String])?.contains("action") == true }.count, 1)
        XCTAssertTrue(answers().isEmpty, "a solved CAPTCHA is no answer of his")
    }

    /// SI2, on a slow network: a press that never reached the page says so, where the step's line stands, moving nothing;
    /// one made while the computer still answers the last is taken and sent after it.
    func testAPressThatDidNotLandSaysSoAndTheNextIsTakenMeanwhile() {
        let ref = "dec_00000000ca9c"
        launch("SI2")
        appears(field, "the thread")
        step(1)
        openCard(ref)
        let captcha = element(AID.signInCaptcha(ref))
        appears(captcha, "the CAPTCHA")
        poll("its picture, whole above Life's field") {
            captcha.frame.height > captcha.frame.width && app.buttons["Skip this site"].isHittable
        }
        let (place, top) = (captcha.frame, captcha.coordinate(withNormalizedOffset: .init(dx: 0.3, dy: 0.01)))
        top.tap()
        poll("the computer still answering") { captcha.value as? String == "Your computer is still answering" }
        keep("still answering")
        top.tap()
        appears(text("That tap didn’t land"), "what became of the first press")
        XCTAssertEqual(captcha.frame, place, "the picture stays where it was")
        poll("both presses, each sent once") { presses() == 2 }
        poll("the next answer taking long too") { captcha.value as? String == "Your computer is still answering" }
        keep("a tap that did not land")
        poll("the computer to be done with them") { captcha.value as? String != "Your computer is still answering" }
        captcha.tap()
        appears(text("CAPTCHA solved"), "the card, settled")
        XCTAssertEqual(presses(), 3)
    }

    private func presses() -> Int {
        calls().filter { ($0["fields"] as? [String])?.contains("action") == true }.count
    }

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
