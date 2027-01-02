import XCTest

@MainActor final class LiveVoiceTests: FlowTest {
    deinit { /* FlowTest tears down the app. */  }

    func testTypeClearStartAndEnd() {
        app.launchArguments = ["-liveVoiceDemo", "composer", "-catalogScheme", "dark", "-e2eKeepAnimations", "YES"]
        app.launch()

        appears(field, "Life composer")
        let talk = app.buttons["Talk with Life"].firstMatch
        appears(talk, "voice button in Send's slot")

        // Type words -> Send appears, Clear appears, and Talk with Life moves left of Dictate.
        tapAtRest(field)
        keyboardComesUp("Life keyboard")
        app.typeText("Did Nora answer")

        let sendButton = app.buttons["Send"].firstMatch
        let clearButton = app.buttons["Clear text"].firstMatch
        appears(sendButton, "Send button after typing")
        appears(clearButton, "Clear text button after typing")
        appears(talk, "Talk with Life button left of microphone")
        XCTAssertLessThan(talk.frame.maxX, dictate.frame.minX + 4)

        // Clear text -> field empties and Talk with Life returns to Send's slot.
        tapAtRest(clearButton)
        vanishes(clearButton, "Clear text button after clearing")
        appears(talk, "Talk with Life back in Send's slot")
        XCTAssertGreaterThan(talk.frame.minX, dictate.frame.maxX - 4)

        // Start live voice -> bar opens, mic leaves, words arrive from script, mute toggles, end closes bar.
        tapAtRest(talk)
        let bar = app.descendants(matching: .any)[AID.liveVoiceBar].firstMatch
        appears(bar, "live voice bar")
        vanishes(dictate, "microphone leaves while live voice is open")

        let mute = app.buttons[AID.liveVoiceMute].firstMatch
        appears(mute, "mute button")
        let settings = app.buttons[AID.liveVoiceSettings].firstMatch
        appears(settings, "the voice's settings, left of the microphone")
        XCTAssertLessThanOrEqual(settings.frame.maxX, mute.frame.minX)
        tapAtRest(mute)

        let end = app.buttons[AID.liveVoiceEnd].firstMatch
        appears(end, "end button")
        tapAtRest(end)
        vanishes(bar, "live voice bar closes on End")
        appears(dictate, "microphone returns after End")
    }

    /// One line said stands as near the pill's top as the field's words are to its bottom, no room kept over it.
    func testOneLineLeavesNoGapOverIt() {
        app.launchArguments = ["-liveVoiceDemo", "listening", "-catalogScheme", "dark"]
        app.launch()
        let bar = app.descendants(matching: .any)[AID.liveVoiceBar].firstMatch
        appears(bar, "live voice bar")
        let words = app.descendants(matching: .any)[AID.liveVoiceWords].firstMatch
        appears(words, "Listening")
        XCTAssertLessThanOrEqual(words.frame.minY - bar.frame.minY, 14)
        XCTAssertLessThan(words.frame.height, 30)
    }

    /// A conversation that lacks a key opens the key's page; leaving it without one comes back to the same line, nothing
    /// moved and nothing started.
    func testAMissingKeyOpensItsPageAndDecliningStays() {
        app.launchEnvironment["E2E_LIVE_VOICE"] = "openai"
        app.launchEnvironment["E2E_LIVE_VOICE_NEEDS"] = "missing_key"
        launch("PLUG1")
        let talk = app.buttons["Talk with Life"].firstMatch
        appears(talk, "voice button")
        tapAtRest(talk)
        let add = app.buttons["Add key"].firstMatch
        appears(add, "the step that settles it")
        let before = add.frame
        tapAtRest(add)
        let keyField = app.descendants(matching: .any)[AID.liveVoiceKeyField].firstMatch
        appears(keyField, "the OpenAI key's page")
        app.buttons["Close"].firstMatch.tap()
        vanishes(keyField, "the key's page")
        appears(add, "the same line")
        XCTAssertEqual(add.frame, before)
        XCTAssertFalse(app.descendants(matching: .any)[AID.liveVoiceBar].firstMatch.exists)
        tapAtRest(app.buttons["Dismiss"].firstMatch)
        vanishes(add, "the line once dismissed")
    }

    func testGearOpensTheLiveVoicePage() {
        app.launchEnvironment["E2E_LIVE_VOICE"] = "gemini"
        launch("PLUG1")
        let talk = app.buttons["Talk with Life"].firstMatch
        appears(talk, "voice button")
        tapAtRest(talk)
        let settings = app.buttons[AID.liveVoiceSettings].firstMatch
        appears(settings, "the voice's settings")
        tapAtRest(settings)
        appears(text("Add your OpenAI key"), "the Live voice page")
        // Reading a page ends nothing: the conversation is still there on the way back.
        app.navigationBars.buttons.firstMatch.tap()
        appears(app.buttons[AID.liveVoiceEnd].firstMatch, "the same conversation")
    }
}
