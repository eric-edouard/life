import LifeSettingsMeta
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// The way to `ChangedByYouPage`, there only while he changed something.
struct ChangedByYouRow: View {
    let area: SettingsArea
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let place = onboarding?.pendantPlace ?? .none
        let count = settings.value.map { ChangedByYouPage.changed(in: area, of: $0, place: place).count } ?? 0
        if count > 0 {
            SettingsRowButton(
                title: ChangedByYouPage.title, detail: count == 1 ? "1 setting" : "\(count) settings",
                id: AID.settingsDefaults,
                zooming: { door.openSettings(.defaults(area), zoom: .from($0)) }
            )
        }
    }
}

/// What he changed, in one area or (nil) in all of them under each one's name: what each is now, how Life came struck
/// through, and its way back.
struct ChangedByYouPage: View {
    static let title = "Changed by you"

    let area: SettingsArea?
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    /// Life's reason under each setting it refused, by key.
    @State private var failures: [String: String] = [:]

    static func changed(in area: SettingsArea?, of view: SettingsView, place: ReportedPendant.Place) -> [Setting] {
        view.settings.filter {
            let home = SettingsMap.home(of: $0.key, in: $0.section)
            return $0.isChanged && !$0.isUnavailable && home != .developer && (area == nil || home.area == area)
                && isVisibleSetting($0, view: view, place: place)
        }
    }

    var body: some View {
        SettingsPageScaffold(title: Self.title, question: area?.title, ask: area?.ask ?? .home) {
            if let view = settings.value {
                let changed = Self.changed(in: area, of: view, place: onboarding?.pendantPlace ?? .none)
                if changed.isEmpty {
                    Text("Nothing changed here.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                if area == nil {
                    ForEach(SettingsArea.allCases, id: \.self) { each in
                        let there = changed.filter { SettingsMap.home(of: $0.key, in: $0.section).area == each }
                        if !there.isEmpty {
                            SettingsGroupTitle(title: each.title)
                            ForEach(there) { row($0) }
                        }
                    }
                } else {
                    ForEach(changed) { row($0) }
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
    }

    private func row(_ setting: Setting) -> some View {
        ChangedSetting(
            title: setting.label, now: setting.now,
            came: setting.words(setting.default) ?? setting.unsetWords,
            failure: failures[setting.key]
        ) { putBack(setting) }
        .disabled(reachability.isOutOfReach)
    }

    private func putBack(_ setting: Setting) {
        Optional(door).change(setting, to: .null) { confirmed in
            failures[setting.key] = nil
            Task {
                failures[setting.key] = await settingsActions.changeSetting(setting, to: .null, confirmed: confirmed)
                    .refusal
            }
        }
    }
}

private struct ChangedSetting: View {
    let title: String
    let now: String
    /// How Life came.
    let came: String
    var failure: String?
    let putBack: () -> Void
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            layout {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.line).foregroundStyle(Palette.muted)
                    Text(now).font(.header).foregroundStyle(Palette.fg).lineLimit(3)
                    Text(came).font(.line).strikethrough().foregroundStyle(Palette.muted).lineLimit(2)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(title)
                .accessibilityValue("\(now). Before: \(came)")
                GlassKey(title: "Put back", isDisabled: !isEnabled, action: putBack)
                    .accessibilityLabel("Put back: \(title)")
            }
            SettingsFailure(text: failure)
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.Settings.changedRow)
    }
}

#if DEBUG
    private struct ChangedSettingSamples: View {
        var body: some View {
            SettingsPageScaffold(title: ChangedByYouPage.title, question: "Computer", ask: .computer) {
                ChangedSetting(title: "Backup", now: "On", came: "Off") { /* made up */  }
                ChangedSetting(title: "Remote access", now: "https://life.example.com", came: "Not set") {
                    /* made up */
                }
                ChangedSetting(
                    title: "Unlock from iPhone", now: "On", came: "Off", failure: "Your computer didn’t answer."
                ) { /* made up */  }
            }
            .inPreviewStack()
            .environment(OutsideThreadDoor())
        }
    }

    #Preview("Changed by you") { ChangedSettingSamples() }
    #Preview("Changed by you, dark") { ChangedSettingSamples().preferredColorScheme(.dark) }
    #Preview("Changed by you, largest text") { ChangedSettingSamples().dynamicTypeSize(.accessibility5) }
    #Preview("Changed by you, a page of it") {
        ChangedByYouPage(area: .phone).areaPreview(["phone.siri": "false"])
    }
    #Preview("Changed by you, not read yet") { ChangedByYouPage(area: .phone).areaPreview(isRead: false) }
#endif
