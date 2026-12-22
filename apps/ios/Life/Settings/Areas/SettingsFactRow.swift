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

/// A row that opens something and can say it needs him, or lead with a network's mark.
struct SettingsOpenRow: View {
    let title: String
    var detail: String?
    var isFlagged = false
    var network: String?
    var id: String?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: Metrics.Spacing.m) {
                if let network { NetworkMark(network: network, size: Metrics.Chat.headFace) }
                SettingsRowWords(title: title, detail: detail, isFlagged: isFlagged)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.forward").font(.heading).foregroundStyle(Palette.muted)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .identified(id)
    }
}

private struct SettingsRowWords: View {
    let title: String
    let detail: String?
    let isFlagged: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            if let detail { Text(detail).font(.line).foregroundStyle(isFlagged ? Palette.flag : Palette.muted) }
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

/// `SettingsSwitchLine` over one of Life's settings: his tap shows at once, asks first when the setting's rules do, and
/// goes back with Life's reason when it refuses.
struct SettingsLiveSwitch: View {
    let setting: Setting
    /// Nil: the setting's own name.
    var title: String?
    var detail: String?
    var isFlagged = false
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: Bool?
    @State private var failure: String?

    var body: some View {
        Group {
            if setting.isUnavailable {
                SettingsFactRow(title: title ?? setting.label, detail: "Unknown")
            } else {
                SettingsSwitchLine(
                    title: title ?? setting.label, detail: detail, isFlagged: isFlagged,
                    isOn: pending ?? setting.value.isOn, failure: failure, set: change
                )
                .disabled(life.isOutOfReach)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AID.settingsRow(setting.key))
        .onChange(of: setting.value) { pending = nil }
    }

    private func change(_ isOn: Bool) {
        door.change(setting, to: .bool(isOn)) { confirmed in
            (pending, failure) = (isOn, nil)
            Task {
                failure = await life.changeSetting(setting, to: .bool(isOn), confirmed: confirmed)
                pending = nil
            }
        }
    }
}

#Preview("Facts: calm, flagged, long, a network") {
    ScrollView {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            SettingsFactRow(title: "Connection", detail: "Works")
            SettingsFactRow(title: "Google sign-in", detail: "Not set up", isFlagged: true) {
                GlassKey(title: "Set up") {}
            }
            SettingsSwitchLine(
                title: "Keep awake while agents work", detail: "Already covered by Never sleep", isOn: true,
                failure: "Your computer didn’t answer."
            ) { _ in }
            SettingsOpenRow(title: "Telegram", detail: "Signed out", isFlagged: true, network: "telegram") {}
        }
        .padding(.horizontal, Metrics.gutter)
    }
    .background(Palette.bg)
}
