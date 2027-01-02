import LifeNavigation
import LifeSettingsMeta
import Testing

@Test func settingsAskPanelShowsSuggestionsOnFocusAndMatchesWhileSearching() {
    #expect(SettingsAskPanel.current(isFocused: false, text: "", hasMatches: false) == .hidden)
    #expect(SettingsAskPanel.current(isFocused: false, text: "   \n", hasMatches: false) == .hidden)
    #expect(SettingsAskPanel.current(isFocused: true, text: "", hasMatches: false) == .suggestions)
    #expect(SettingsAskPanel.current(isFocused: true, text: "  ", hasMatches: false) == .suggestions)
    #expect(SettingsAskPanel.current(isFocused: true, text: "sleep", hasMatches: true) == .matches)
    #expect(SettingsAskPanel.current(isFocused: true, text: "dinner", hasMatches: false) == .hidden)
    #expect(SettingsAskPanel.current(isFocused: false, text: "sleep", hasMatches: true) == .matches)
    #expect(SettingsAskPanel.current(isFocused: false, text: "Leave me alone at dinner", hasMatches: false) == .hidden)
}
