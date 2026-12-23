import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Settings: its first screen pushed on a tab's stack, or a sheet with its own stack when a link or a card opens one
/// place in it (`life://open?screen=settings/<place>`: a page of the phone, an area, a section or a setting's key).
struct SettingsScreen: View {
    var initial: SettingsPlace?
    var isPushed = false
    @Environment(\.dismiss) private var dismiss
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    /// Where it opened has been taken: once, after the first read on a cold cache (#2827).
    @State private var hasOpenedInitial = false

    var body: some View {
        if isPushed {
            SettingsHome()
        } else if initial == .ownerVoice && onboarding.record.showsFlow {
            OwnerVoicePage()
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else if case .reconnectNetwork(let source) = initial {
            // A card or chat opens sign-in directly. Done returns to where the owner tapped.
            NetworkReconnectPage(source: source, label: NetworkName.name(source))
                .toolbar { CloseItem { dismiss() } }
                .sheetStack()
        } else {
            PageRouter(path: Binding(get: { door.settingsPath }, set: { door.settingsPath = $0 })) {
                SettingsHome()
                    .toolbar { CloseItem { dismiss() } }
                    .navigationDestination(for: SettingsPath.self) { page in
                        SettingsPageView(page: page).toolbar { CloseItem { dismiss() } }
                    }
            }
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .onAppear { openInitial() }
            .task {
                await life.refreshSettings()
                openInitial()
            }
        }
    }

    /// Opens where the link said, once: at once from a kept read, else when the first read lands.
    private func openInitial() {
        guard !hasOpenedInitial, door.settingsPath.isEmpty, let initial else { return }
        switch initial {
        case .ownerVoice: door.settingsPath = [.ownerVoice]
        case .phone(let page): door.settingsPath = [.phone(page)]
        case .reconnectNetwork: return
        case .setting(let key):
            guard let view = settings.value else { return }
            guard let place = SettingsMap.place(of: key, in: view) else { break }
            door.settingsPath = place.path
            if let setting = place.setting.flatMap(view.setting) { door.openSetting(setting) }
        }
        hasOpenedInitial = true
    }
}

/// Pendant-only controls follow the same visibility in search and sections.
func isVisibleSetting(_ setting: Setting, view: SettingsView?) -> Bool {
    setting.isVisible(hasPendant: view?.phone.hasNoPendant != true)
}
