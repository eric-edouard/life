import LifeNavigation
import LifeSettingsMeta
import Testing

struct SettingsSearchSelectionTests {
    @Test func defaultsToFirstMatchAndOpensOnSinglePress() {
        var state = SettingsSearchSelection<String>()
        #expect(!state.isActive)
        #expect(state.resolved(in: ["a", "b"]) == .unselected)

        state.updateQuery("sleep")
        #expect(state.isActive)
        // With matches, first match is selected by default; Return opens it on one press (never sends).
        #expect(state.resolved(in: ["a", "b"]) == .result("a"))
        let openFirst = state.pressReturn(in: ["a", "b"])
        #expect(openFirst == .open("a"))
        state.releaseReturn()

        // Down moves through matches to Ask Life and clamps there.
        state.move(1, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .result("b"))
        state.move(1, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .askLife)
        state.move(1, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .askLife)

        // Up moves back into matches and clamps at first match.
        state.move(-5, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .result("a"))

        // Typing resets selection back to default.
        state.move(2, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .askLife)
        state.updateQuery("sleep now")
        #expect(state.resolved(in: ["a", "b"]) == .result("a"))
    }

    @Test func noMatchesRequiresReleaseBeforeSecondReturnCanSend() {
        var state = SettingsSearchSelection<String>()
        state.updateQuery("zzzz-no-match")
        // Ask Life is never selected by default.
        #expect(state.resolved(in: []) == .unselected)

        // First press selects and highlights Ask Life without sending.
        let first = state.pressReturn(in: [])
        #expect(first == .selectAskLife)
        #expect(state.resolved(in: []) == .askLife)
        #expect(state.isReturnHeld)

        // Held Return (repeated press without release) must NOT send; missing release also fails safe.
        let heldRepeat = state.pressReturn(in: [])
        #expect(heldRepeat == .ignore)

        // Real key release re-arms Return; second press now sends.
        state.releaseReturn()
        #expect(!state.isReturnHeld)
        let second = state.pressReturn(in: [])
        #expect(second == .sendAskLife)
        state.releaseReturn()

        // Arrow Down or Up from .unselected also selects Ask Life.
        state.updateQuery("still-none")
        state.move(1, in: [])
        #expect(state.resolved(in: []) == .askLife)
        state.updateQuery("still-none-2")
        state.move(-1, in: [])
        #expect(state.resolved(in: []) == .askLife)
    }

    @Test func dynamicMatchChangesNeverAccidentallySelectOrLeaveAskLife() {
        var state = SettingsSearchSelection<String>()
        state.updateQuery("sleep")
        state.move(1, in: ["a", "b"])
        #expect(state.resolved(in: ["a", "b"]) == .result("b"))

        // Selected match disappears, another remains -> falls back to first remaining match, never Ask Life.
        #expect(state.resolved(in: ["a", "c"]) == .result("a"))

        // All matches disappear (e.g. refresh shrinks list to empty) -> falls back to .unselected, NEVER Ask Life.
        #expect(state.resolved(in: []) == .unselected)
        let afterShrink = state.pressReturn(in: [])
        #expect(afterShrink == .selectAskLife)
        state.releaseReturn()

        // Once Ask Life is explicitly selected, growing the list keeps Ask Life selected (never jumps to a setting).
        #expect(state.resolved(in: ["a", "b", "c"]) == .askLife)
        let sendAfterGrow = state.pressReturn(in: ["a", "b", "c"])
        #expect(sendAfterGrow == .sendAskLife)
    }

    @Test func escapeClearsSearchFirstAndSkipsHiddenPanelWhenOutOfReach() {
        var state = SettingsSearchSelection<String>(query: "sleep", selection: .askLife)
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: !state.query.isEmpty, isFloatingColumnOpen: true, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .clearSearch)
        let didClear = state.clearIfActive()
        #expect(didClear)
        #expect(state.query.isEmpty)
        #expect(state.selection == .unselected)
        let didClearAgain = state.clearIfActive()
        #expect(!didClearAgain)

        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: true, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .closeFloatingColumn)
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .closeOverviewOverlay)
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: false,
                showsOutOfReachCard: true, overviewHasOpenOverlay: true) == .leaveSettings)
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: true,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .popPage)
    }
}
