import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Every setting, A to Z, by the names the pages use.
struct AllSettingsPage: View {
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @State private var search = ""

    var body: some View {
        let view = settings.value
        let words = search.trimmingCharacters(in: .whitespaces)
        let state = onboarding?.pendantState
        let found =
            words.isEmpty
            ? SettingsFind.all(in: view, includesDeveloper: isDeveloperShown, pendantState: state)
            : SettingsFind.matches(words, in: view, pendantState: state)
        SettingsPageScaffold(title: "All settings", question: "A to Z") {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if view == nil { ReadWait(state: settings[""]) }
                if found.isEmpty {
                    Text("No setting has that name.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                ForEach(Array(found.enumerated()), id: \.element.id) { index, item in
                    // Letters over the whole list; a search is short enough without them.
                    if words.isEmpty, index == 0 || found[index - 1].letter != item.letter {
                        SettingsGroupTitle(title: item.letter)
                    }
                    SettingsRowButton(
                        title: item.title, detail: item.detail, id: item.accessibilityID,
                        zooming: { door.openSettings(item, in: view, zoom: .from($0)) }
                    )
                }
            }
        }
        .searchable(text: $search, prompt: "Search settings")
    }
}
