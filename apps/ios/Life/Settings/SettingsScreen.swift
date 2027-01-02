import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Settings: its first screen pushed on a tab's stack, or a sheet with its own stack when a link or a card opens one
/// place in it (`life://open?screen=settings/<place>`: a page of the phone, an area, a section or a setting's key).
struct SettingsScreen: View {
    var initial: SettingsPlace?
    var isPushed = false
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    /// Where it opened has been taken: once, after the first read on a cold cache (#2827).
    @State private var hasOpenedInitial = false

    var body: some View {
        if isPushed {
            SettingsHome()
        } else if case .reconnectNetwork(let source) = initial {
            // A card or chat opens sign-in directly. Done returns to where the owner tapped.
            NetworkSignIn(source: source, label: NetworkName.name(source))
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else {
            PageRouter(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 })) {
                SettingsHome()
                    .toolbar { CloseItem { dismiss() } }
                    .navigationDestination(for: SettingsStep.self) { step in
                        SettingsPageView(page: step.page).toolbar { CloseItem { dismiss() } }
                            .modifier(PageTransition(source: step.zoomFrom))
                    }
            }
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .environment(\.isTopLayer, door.modals.last?.what.modalNavigation == .settings)
            .onAppear { openInitial() }
            .task {
                await settingsActions.refreshSettings()
                openInitial()
            }
        }
    }

    /// Opens where the link said, once: at once from a kept read, else when the first read lands.
    private func openInitial() {
        guard !hasOpenedInitial, door.settingsPath.isEmpty, let initial else { return }
        switch initial {
        case .phone(let page):
            door.settingsPath = (SettingsLinks.pages[page.rawValue] ?? [.phone(page)]).map { SettingsStep($0) }
        case .reconnectNetwork: return
        case .setting(let key):
            let view = settings.value
            guard let place = SettingsMap.place(of: key, in: view) else {
                if view == nil { return }
                break
            }
            door.settingsPath = place.path.map { SettingsStep($0) }
            if let setting = place.setting.flatMap({ view?.setting($0) }) { door.openSetting(setting, zoom: .system) }
        }
        hasOpenedInitial = true
    }
}

/// Pendant-only controls follow the same visibility in search and sections:
/// "I don't use one" only hides them when no pendant is held here or elsewhere.
func isVisibleSetting(_ setting: Setting, view: SettingsView?, place: ReportedPendant.Place) -> Bool {
    setting.isVisible(
        hasPendant: !ReportedPendant.isEffectiveNoPendant(
            hasNoPendant: view?.phone.hasNoPendant == true, place: place))
}
