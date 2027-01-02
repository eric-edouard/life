import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One setting as a line of its area's page: a switch in place, anything else says what it is now and opens. Nothing
/// when Life doesn't send it, or it needs a pendant he doesn't have.
struct AreaSettingLine: View {
    let key: String
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        if let setting = view?.setting(key),
            isVisibleSetting(setting, view: view, place: onboarding?.pendantPlace ?? .none)
        {
            if setting.control == .switch, !setting.isUnavailable {
                LiveSettingRow(setting: setting, look: .line)
            } else {
                SettingsRowButton(
                    title: setting.label, detail: setting.now, id: AID.settingsRow(key),
                    zooming: { door.openSetting(setting, zoom: .from($0)) }
                )
            }
        }
    }
}

/// An area's one choice, at the top of its page: shown at once as he picks it, put back with Life's reason if it isn't
/// kept.
struct AreaChoice: View {
    let setting: Setting
    /// A switch that turns the thing off altogether, offered as one more level before the others.
    var off: Setting?
    /// The level "Off" stands for while he picks it.
    static let off = SettingValue.string("off")
    /// What he picked and Life hasn't kept yet, for the picture under it.
    @Binding var pending: SettingValue?
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?
    /// Counts his picks, so an older one of the same value is not taken for the newest.
    @State private var picks = 0

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(setting.label).font(.rowTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            ChoiceSelector(
                label: setting.label,
                choices: (off == nil ? [] : [(Self.off, "Off")]) + (setting.choices ?? []).map { ($0.value, $0.label) },
                selection: setting.isUnavailable ? nil : selection, choose: choose
            )
            .disabled(reachability.isOutOfReach || setting.isUnavailable)
            if setting.isUnavailable { Text("Unknown").font(.line).foregroundStyle(Palette.muted) }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        // An older pick landing while a newer one waits leaves the newer one shown.
        .onChange(of: setting.value) { _, now in if now == pending { pending = nil } }
    }

    private var isOff: Bool { off?.value.isOn == true }

    private var selection: SettingValue { pending ?? (isOff ? Self.off : setting.value) }

    private func choose(_ value: SettingValue) {
        guard value != selection else { return }
        let isTurningOff = value == Self.off
        let target = isTurningOff ? off ?? setting : setting
        let written = isTurningOff ? .bool(true) : value
        Optional(door).change(target, to: written) { confirmed in
            (pending, failure) = (value, nil)
            picks += 1
            let mine = picks
            Task {
                // With an Off level, a brightness also turns it back on: one write, so a later tap can't land between.
                let save =
                    if let off, !isTurningOff {
                        await settingsActions.changeSettings(
                            [.init(key: setting.key, value: written), .init(key: off.key, value: .bool(false))],
                            under: setting.key)
                    } else {
                        await settingsActions.changeSetting(
                            target, to: written, confirmed: confirmed, under: setting.key)
                    }
                // A newer pick is on its way: this one's end says nothing about it.
                guard mine == picks else { return }
                (pending, failure) = (nil, save.refusal)
            }
        }
    }
}
