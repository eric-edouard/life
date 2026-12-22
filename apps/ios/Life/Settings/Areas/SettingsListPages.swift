import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Every setting, A to Z, by the names the pages use.
struct AllSettingsPage: View {
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var search = ""

    var body: some View {
        let view = life.settings.value
        let words = search.trimmingCharacters(in: .whitespaces)
        let found =
            words.isEmpty
            ? SettingsFind.all(in: view, includesDeveloper: isDeveloperShown) : SettingsFind.matches(words, in: view)
        SettingsPageScaffold(title: "All settings", question: "A to Z") {
            LazyVStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if view == nil { ReadWait(state: life.settings) }
                if found.isEmpty {
                    Text("No setting has that name.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                ForEach(found) { item in
                    SettingsRowButton(title: item.title, detail: item.detail, id: item.accessibilityID) {
                        door.openSettings(item, in: view)
                    }
                }
            }
        }
        .searchable(text: $search, prompt: "Search settings")
    }
}

/// An area whose own page isn't drawn yet: today's pages for it, so nothing is out of reach meanwhile.
struct UndrawnAreaPage: View {
    let area: SettingsArea
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: area.title, ask: .home) {
            if let view = life.settings.value {
                ForEach(view.sections.filter { area.sections.contains($0.id) }) { section in
                    SettingsRowButton(
                        title: section.title,
                        detail: view.needsMac(section.id)
                            ? view.macStepWords?.button : view.summary(of: section.id).nilIfEmpty,
                        id: AID.settingsSection(section.id)
                    ) {
                        door.openSettings(.section(section.id))
                    }
                }
            } else {
                ReadWait(state: life.settings)
            }
            ForEach(SettingsFind.pages(of: area)) { page in
                SettingsRowButton(title: page.title) { door.openSettings(page, in: life.settings.value) }
            }
            if area == .computer, isDeveloperShown {
                SettingsRowButton(title: "Developer", detail: "For building and testing Life") {
                    door.openSettings(.developer)
                }
            }
        }
    }
}
