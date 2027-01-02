import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One thing and what it is now, with at most one small thing to do about it. Nothing opens from the row itself.
struct SettingsFactRow<Trailing: View>: View {
    let title: String
    var detail: String?
    /// What it is now needs him.
    var isFlagged = false
    @ViewBuilder var trailing: Trailing
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        layout {
            SettingsRowWords(title: title, detail: detail, isFlagged: isFlagged)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            trailing
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.Settings.row)
    }
}

extension SettingsFactRow where Trailing == EmptyView {
    init(title: String, detail: String?, isFlagged: Bool = false) {
        self.init(title: title, detail: detail, isFlagged: isFlagged) { EmptyView() }
    }
}

/// A row's name and what it is now.
struct SettingsRowWords: View {
    let title: String
    let detail: String?
    let isFlagged: Bool
    var detailColor: Color?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            if let detail {
                Text(detail).font(.line).foregroundStyle(detailColor ?? (isFlagged ? Palette.flag : Palette.muted))
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A switch with what it does, or why it doesn't yet, under its name.
struct SettingsSwitchLine: View {
    let title: String
    var detail: String?
    var isFlagged = false
    let isOn: Bool
    var failure: String?
    let set: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsFactRow(title: title, detail: detail, isFlagged: isFlagged) {
                RowSwitch(title: title, isOn: isOn, set: set)
            }
            SettingsFailure(text: failure)
        }
    }
}

/// Why something he asked didn't happen, under what he tapped.
struct SettingsFailure: View {
    let text: String?

    var body: some View {
        if let text {
            Text(text).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// Why it can't be done until one side is updated, and the way to it.
struct SettingsUpdateNeeded: View {
    let text: String
    let open: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingsFailure(text: text)
            Button(PhoneCopy.openUpdates, action: open).buttonStyle(.pill(.quiet))
        }
    }
}

/// `SettingsSwitchLine` over one of Life's settings: his tap shows at once, asks first when the setting's rules do, and
/// goes back with Life's reason when it refuses.
struct SettingsLiveSwitch: View {
    let setting: Setting
    /// Nil: the setting's own name.
    var title: String?
    var detail: String?
    var isFlagged = false

    var body: some View {
        Group {
            if setting.isUnavailable {
                SettingsFactRow(title: title ?? setting.label, detail: "Unknown")
            } else {
                LiveSwitch(setting: setting) { isOn, failure, set in
                    SettingsSwitchLine(
                        title: title ?? setting.label, detail: detail, isFlagged: isFlagged, isOn: isOn,
                        failure: failure, set: set)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AID.settingsRow(setting.key))
    }
}

/// One of Life's switches however it is drawn: what it is, why his last tap was refused, and the tap that writes.
struct LiveSwitch<Look: View>: View {
    let setting: Setting
    @ViewBuilder let look: (_ isOn: Bool, _ failure: String?, _ set: @escaping (Bool) -> Void) -> Look
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: Bool?
    @State private var failure: String?
    /// Counts his picks, so an older one of the same value is not taken for the newest.
    @State private var picks = 0

    var body: some View {
        look(pending ?? setting.value.isOn, failure, change)
            .disabled(reachability.isOutOfReach)
            // An older pick landing while a newer one waits leaves the newer one shown.
            .onChange(of: setting.value) { _, now in if now.isOn == pending { pending = nil } }
    }

    private func change(_ isOn: Bool) {
        door.change(setting, to: .bool(isOn)) { confirmed in
            (pending, failure) = (isOn, nil)
            picks += 1
            let mine = picks
            Task {
                let save = await settingsActions.changeSetting(setting, to: .bool(isOn), confirmed: confirmed)
                // A newer pick is on its way: this one's end says nothing about it.
                guard mine == picks else { return }
                (pending, failure) = (nil, save.refusal)
            }
        }
    }
}

#if DEBUG
    #Preview("Facts: calm, flagged, long, a network") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                SettingsFactRow(title: "Connection", detail: "Works")
                SettingsFactRow(title: "Google sign-in", detail: "Not set up", isFlagged: true) {
                    GlassKey(title: "Set up") { /* made up */  }
                }
                SettingsSwitchLine(
                    title: "Keep awake while agents work", detail: "Already covered by Never sleep", isOn: true,
                    failure: "Your computer didn’t answer."
                ) { _ in /* made up */ }
                SettingsRowButton(
                    title: "Telegram", detail: "Signed out", isFlagged: true,
                    tile: ProductTile(product: .telegram, name: "Telegram")
                ) { /* made up */  }
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.bg)
    }
#endif
