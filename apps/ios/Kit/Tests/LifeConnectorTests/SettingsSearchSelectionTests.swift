import LifeNavigation
import Testing

struct SettingsSearchSelectionTests {
    @Test func resultOrderPutsMatchesFirstAndAskLifeLast() {
        var state = SettingsSearchSelection()
        #expect(!state.isActive)
        #expect(state.rowCount(matchCount: 3) == 0)

        state.updateQuery("sleep")
        #expect(state.isActive)
        #expect(state.rowCount(matchCount: 3) == 4)
        #expect(state.clampedIndex(matchCount: 3) == 0)
        #expect(!state.isAskRowSelected(matchCount: 3))

        // Down moves through matches to the trailing Ask Life row, and clamps there.
        state.move(1, matchCount: 3)
        #expect(state.clampedIndex(matchCount: 3) == 1)
        #expect(!state.isAskRowSelected(matchCount: 3))

        state.move(2, matchCount: 3)
        #expect(state.clampedIndex(matchCount: 3) == 3)
        #expect(state.isAskRowSelected(matchCount: 3))

        state.move(1, matchCount: 3)
        #expect(state.clampedIndex(matchCount: 3) == 3)

        // Up moves back into matches and clamps at 0.
        state.move(-10, matchCount: 3)
        #expect(state.clampedIndex(matchCount: 3) == 0)
        #expect(!state.isAskRowSelected(matchCount: 3))

        // Typing a new query resets selection to 0 (nothing auto-sends).
        state.move(3, matchCount: 3)
        #expect(state.isAskRowSelected(matchCount: 3))
        state.updateQuery("sleep now")
        #expect(state.clampedIndex(matchCount: 2) == 0)
        #expect(!state.isAskRowSelected(matchCount: 2))
    }

    @Test func noMatchShowsOnlyAskLifeRow() {
        var state = SettingsSearchSelection()
        state.updateQuery("zzzz-no-such-setting")
        #expect(state.rowCount(matchCount: 0) == 1)
        #expect(state.clampedIndex(matchCount: 0) == 0)
        #expect(state.isAskRowSelected(matchCount: 0))
    }

    @Test func escapeClearsSearchFirstAndSkipsHiddenPanelWhenOutOfReach() {
        var state = SettingsSearchSelection(query: "sleep", selectedIndex: 2)
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: !state.query.isEmpty, isFloatingColumnOpen: true, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .clearSearch)
        let didClear = state.clearIfActive()
        #expect(didClear)
        #expect(state.query.isEmpty)
        #expect(state.selectedIndex == 0)
        let didClearAgain = state.clearIfActive()
        #expect(!didClearAgain)

        // After search clears: floating column closes next.
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: true, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .closeFloatingColumn)

        // Overview overlay closes when overview is visible and not covered by the out-of-reach card.
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: false,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .closeOverviewOverlay)

        // While the out-of-reach card covers the overview, Escape skips the hidden panel step and leaves Settings.
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: false,
                showsOutOfReachCard: true, overviewHasOpenOverlay: true) == .leaveSettings)

        // With pushed pages, Escape pops one page back.
        #expect(
            SettingsEscapeAction.next(
                hasSearchText: false, isFloatingColumnOpen: false, hasPushedPages: true,
                showsOutOfReachCard: false, overviewHasOpenOverlay: true) == .popPage)
    }
}
