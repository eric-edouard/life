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
    /// Where it opened has been taken, or he went elsewhere first: once, when a read places it (#2827).
    @State private var hasOpenedInitial = false
    /// The last read Life had answered as he followed the link.
    @State private var answeredBefore: Date?
    /// Life answered without what the link named.
    @State private var isNowhere = false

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
                    // This sheet covers `ToastHost`, so it says it itself, over the page: nothing moves.
                    .overlay(alignment: .top) {
                        if isNowhere { SettingIsNowhereNote().transition(.opacity) }
                    }
                    .navigationDestination(for: SettingsStep.self) { step in
                        SettingsPageView(page: step.page).toolbar { CloseItem { dismiss() } }
                            .modifier(PageTransition(source: step.zoomFrom))
                    }
            }
            .background(Palette.sheet)
            .presentationBackground(Palette.sheet)
            .environment(\.isTopLayer, door.modals.last?.what.modalNavigation == .settings)
            .onAppear {
                answeredBefore = settings.confirmedAt()
                openInitial()
            }
            .onChange(of: settings.confirmedAt()) { openInitial() }
            .onChange(of: door.settingsLinkStand()) { was, stand in
                if stand == .left { hasOpenedInitial = true } else if was == .reconnecting { openInitial() }
            }
            .task(id: isNowhere) { await clearNowhereNote() }
            .task { await settingsActions.refreshSettings() }
        }
    }

    private func clearNowhereNote() async {
        guard isNowhere else { return }
        do { try await Task.sleep(for: .seconds(5)) } catch { return }
        Motion.animate(Motion.toast) { isNowhere = false }
    }

    /// Opens where the link said, once: at once from a kept read, else when a read lands, however many failed before.
    private func openInitial() {
        guard !hasOpenedInitial, door.settingsLinkStand() == .inFront, let initial else { return }
        switch initial {
        case .phone(let page):
            door.settingsPath = (SettingsLinks.pages[page.rawValue] ?? [.phone(page)]).map { SettingsStep($0) }
        case .reconnectNetwork: return
        case .setting(let key):
            let view = settings.value
            switch SettingsMap.linkEnd(of: key, in: view, isFresh: settings.confirmedAt() != answeredBefore) {
            case .waits: return
            case .isNowhere:
                Motion.animate(Motion.toast) { isNowhere = true }
                AccessibilityNotification.Announcement(SettingIsNowhereNote.words).post()
            case .opens(let place):
                door.settingsPath = place.path.map { SettingsStep($0) }
                if let setting = place.setting.flatMap({ view?.setting($0) }) {
                    door.openSetting(setting, zoom: .system)
                }
            }
        }
        hasOpenedInitial = true
    }
}

/// A toast's look, on the sheet that covers the toasts. It takes no touch from the page under it.
private struct SettingIsNowhereNote: View {
    static let words = "This setting isn’t available here"
    @ScaledMetric private var markSize: CGFloat = 13

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(.settings, size: markSize).foregroundStyle(Palette.muted).accessibilityHidden(true)
            Text(Self.words).font(.heading).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.xs)
        .frame(minHeight: Metrics.toast)
        .glassEffect(.bar, in: .rect(cornerRadius: Metrics.toast / 2))
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.s)
        .allowsHitTesting(false)
    }
}

extension Toasts {
    /// Life answered, and neither it nor this app has what a link named.
    func saySettingIsNowhere() {
        post(
            Toast(mark: .settings, title: SettingIsNowhereNote.words), about: .notice("settingsLink"),
            stay: .seconds(5))
    }
}

/// Pendant-only controls follow the same visibility in search and sections:
/// "I don't use one" only hides them when no pendant is held here or elsewhere.
func isVisibleSetting(_ setting: Setting, view: SettingsView?, place: ReportedPendant.Place) -> Bool {
    setting.isVisible(
        hasPendant: !ReportedPendant.isEffectiveNoPendant(
            hasNoPendant: view?.phone.hasNoPendant == true, place: place))
}
