import LifeSettingsMeta
import LifeActions
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Security: who can use Life, and what opens with his face.
struct SecurityPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(VaultSummary.self) private var vaultSummary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var pending: String?
    @State private var picks = 0
    @State private var failure: String?

    var body: some View {
        SettingsPageScaffold(
            title: SettingsArea.security.title,
            question: "Who can use Life, and what opens with your face.",
            ask: .security
        ) {
            if let view = settingsRead.value {
                let place = onboarding?.pendantPlace ?? (capture.hasKnownPendant ? .here : .none)
                if capture.hasKnownPendant, let setting = view.setting(SettingsMap.heyLifeCheck),
                    isVisibleSetting(setting, view: view, place: place)
                {
                    heyLifeCard(setting)
                }
                VStack(spacing: Metrics.Spacing.zero) {
                    rows(view)
                }
                .padding(.top, Metrics.Spacing.l)
            } else {
                ReadWait(state: settingsRead[""])
            }
        }
        .task {
            async let settings: Void = life.refreshSettings()
            async let vault: Void = vaultSummary.refreshLocal()
            _ = await (settings, vault)
        }
        .onChange(of: scenePhase) { _, next in
            if next == .active { Task { await vaultSummary.refreshLocal() } }
        }
        .onChange(of: settingsActions.vaultAdditions) {
            Task { await vaultSummary.refreshLocal() }
        }
    }

    @ViewBuilder private func heyLifeCard(_ setting: Setting) -> some View {
        let current = pending ?? (setting.isUnavailable ? nil : setting.value.text)
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text("Hey Life listens to").font(.rowTitle).foregroundStyle(Palette.fg)
            layout {
                choice(
                    title: "Me saying\n“Hey Life”", litBars: 4, isOn: current == "wake",
                    isDisabled: setting.isUnavailable || life.isOutOfReach
                ) { pick(setting, value: "wake") }
                choice(
                    title: "Only my voice,\nevery word", litBars: 12, isOn: current == "everything",
                    isDisabled: setting.isUnavailable || life.isOutOfReach
                ) { pick(setting, value: "everything") }
            }
            .fixedSize(horizontal: false, vertical: !dynamicTypeSize.isAccessibilitySize)
            if setting.isUnavailable {
                SettingsNoteLine(text: "Unknown right now.")
            }
            SettingsFailure(text: failure)
        }
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
    }

    private func choice(
        title: String, litBars: Int, isOn: Bool, isDisabled: Bool, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: Metrics.Spacing.s) {
                VoiceBars(lit: litBars)
                Text(title).font(isOn ? .lineStrong : .line).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .foregroundStyle(isOn ? Palette.bg : Palette.muted)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, maxHeight: .infinity)
            .padding(.horizontal, Metrics.Spacing.s)
            .padding(.vertical, Metrics.Spacing.m)
            .background(isOn ? Palette.fg : Palette.wash, in: .rect(cornerRadius: Metrics.Radius.pill))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .disabled(isDisabled)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    private func pick(_ setting: Setting, value: String) {
        guard (pending ?? setting.value.text) != value else { return }
        Optional(door).change(setting, to: .string(value)) { confirmed in
            picks += 1
            let thisPick = picks
            (pending, failure) = (value, nil)
            Task {
                let refusal = await life.changeSetting(setting, to: .string(value), confirmed: confirmed).refusal
                guard picks == thisPick else { return }
                failure = refusal
                pending = nil
            }
        }
    }

    /// Fed from `VaultSummary` (never reads Keychain in `body`, never counts the computer password).
    private var vaultDetail: String {
        switch (vaultSummary.logins, vaultSummary.cards) {
        case (.unread, _):
            return " "
        case (_, .unread) where PhoneServices.keepsPaymentCards:
            return " "
        case (.failed, _):
            return "Couldn’t read what’s saved"
        case (_, .failed) where PhoneServices.keepsPaymentCards:
            return "Couldn’t read what’s saved"
        case (.known(let logins, _), let cardsRead):
            let cards = PhoneServices.keepsPaymentCards ? (cardsRead.value?.count ?? 0) : 0
            if logins + cards == 0 {
                return PhoneServices.keepsPaymentCards ? "Logins and cards. None yet" : "Logins. None yet"
            }
            return PhoneServices.keepsPaymentCards ? loginsAndCards(logins, cards) : VaultCopy.plural(logins, "login")
        }
    }

    @ViewBuilder private func rows(_ view: SettingsView) -> some View {
        let unlockState = vault.unlockStatus(view)
        let unlockDetail =
            unlockState.isReady ? "On, with \(vault.status?.biometry.name ?? "biometrics")" : unlockState.summary
        SettingsRowButton(
            title: "Unlock from iPhone", detail: unlockDetail,
            mark: vault.status?.biometry.sensor == .touch ? .touchID : .faceID,
            id: AID.settingsRow(SettingsMap.unlockFromPhone),
            zooming: { door.open(.computer(.unlock), zoom: .from($0)) }
        )
        SettingsRowButton(
            title: "Codes and passwords", detail: "From your messages",
            mark: .key, id: AID.settingsRow("codes"),
            zooming: { door.openSettings(.codes, zoom: .from($0)) }
        )
        SettingsRowButton(
            title: "Your Vault",
            detail: vaultDetail,
            mark: .lock, id: AID.vault,
            zooming: { door.openSettings(.vault, zoom: .from($0)) }
        )
        let apps = ConnectedAppsPage.grouped(view.pairedApps).count
        SettingsRowButton(
            title: "Connected apps",
            detail: apps == 0 ? "None" : apps == 1 ? "1 app can reach Life" : "\(apps) apps can reach Life",
            mark: .apps, id: AID.settingsSection("privacy.connectedApps"),
            zooming: { door.openSettings(.privacy(.connectedApps), zoom: .from($0)) }
        )
        let plugins = view.plugins
        let pendingCount = plugins.filter { $0.needsApproval == true || $0.isPendingApproval }.count
        let brokenCount = plugins.filter { $0.error != nil }.count
        let onCount = plugins.filter(\.isEnabled).count
        let pluginsDetail: String =
            if plugins.isEmpty {
                "None"
            } else if pendingCount > 0 {
                pendingCount == 1 ? "1 needs review" : "\(pendingCount) need review"
            } else if brokenCount > 0 {
                brokenCount == 1 ? "1 can’t run" : "\(brokenCount) can’t run"
            } else if onCount == 0 {
                "\(plugins.count) off"
            } else {
                "\(onCount) of \(plugins.count) on"
            }
        SettingsRowButton(
            title: "Plugins",
            detail: pluginsDetail,
            mark: .sparkle, id: AID.settingsSection("plugins"),
            zooming: { door.openSettings(.plugins, zoom: .from($0)) }
        )
        changedByYouRow { ChangedByYouRow(area: .security) }
    }
}

/// Twelve vertical bars: the first `lit` at full ink, the rest quiet, showing wake-only vs every-word check.
private struct VoiceBars: View {
    let lit: Int
    private static let heights: [CGFloat] = [10, 18, 24, 14, 20, 9, 16, 22, 12, 17, 8, 13]
    private static let fieldHeight: CGFloat = 26

    var body: some View {
        HStack(spacing: 3) {
            ForEach(Array(Self.heights.enumerated()), id: \.offset) { index, height in
                RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                    .fill(.primary)
                    .opacity(index < lit ? 1 : 0.22)
                    .frame(width: 3, height: height)
            }
        }
        .frame(height: Self.fieldHeight)
        .accessibilityHidden(true)
    }
}
