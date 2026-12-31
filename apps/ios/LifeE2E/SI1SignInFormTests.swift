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

    private func keep(_ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        (shot.name, shot.lifetime) = (name, .keepAlways)
        add(shot)
    }
}
