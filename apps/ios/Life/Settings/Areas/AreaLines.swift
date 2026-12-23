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
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        if let setting = view?.setting(key), isVisibleSetting(setting, view: view) {
            if setting.control == .switch, !setting.isUnavailable {
                LiveSettingRow(setting: setting, look: .line).standsInPair()
            } else {
                SettingsRowButton(title: setting.label, detail: setting.now, id: AID.settingsRow(key)) {
                    door.openSetting(setting)
                }
            }
        }
    }
}

/// The foot of an area's More: whatever lives there that the page doesn't name, then Defaults.
struct AreaMoreFoot: View {
    let area: SettingsArea
    /// The keys the page already draws.
    let drawn: Set<String>
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let view = settings.value {
            let rest = view.settings.filter { isVisibleSetting($0, view: view) && !drawn.contains($0.id) }
            SettingGroups(groups: SettingsMap.groups(of: area, in: rest))
            ForEach(
                (instructions.value?.defaults ?? []).filter {
                    SettingsMap.home(of: $0.setting.key, in: $0.section) == .more(area)
                }
            ) { row in
                LiveSettingRow(setting: row.setting, instruction: row.pick)
            }
            let changed = SettingsDefaultsPage.changed(in: area, of: view).count
            SettingsRowButton(
                title: "Defaults",
                detail: changed == 0
                    ? "Nothing changed" : changed == 1 ? "1 setting changed" : "\(changed) settings changed",
                id: AID.settingsDefaults
            ) { door.openSettings(.defaults(area)) }
            .padding(.top, Metrics.Spacing.l)
        }
    }
}

/// An area's one choice, at the top of its page: shown at once as he picks it, put back with Life's reason if it isn't
/// kept.
struct AreaChoice: View {
    let setting: Setting
    /// What he picked and Life hasn't kept yet, for the picture under it.
    @Binding var pending: SettingValue?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?
    /// Counts his picks, so an older one of the same value is not taken for the newest.
    @State private var picks = 0

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(setting.label).font(.rowTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            ChoiceSelector(
                label: setting.label, choices: (setting.choices ?? []).map { ($0.value, $0.label) },
                selection: setting.isUnavailable ? nil : pending ?? setting.value, choose: choose
            )
            .disabled(life.isOutOfReach || setting.isUnavailable)
            if setting.isUnavailable { Text("Unknown").font(.line).foregroundStyle(Palette.muted) }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        // An older pick landing while a newer one waits leaves the newer one shown.
        .onChange(of: setting.value) { _, now in if now == pending { pending = nil } }
    }

    private func choose(_ value: SettingValue) {
        guard value != pending ?? setting.value else { return }
        Optional(door).change(setting, to: value) { confirmed in
            (pending, failure) = (value, nil)
            picks += 1
            let mine = picks
            Task {
                let save = await life.changeSetting(setting, to: value, confirmed: confirmed)
                // A newer pick is on its way: this one's end says nothing about it.
                guard mine == picks else { return }
                (pending, failure) = (nil, save.refusal)
            }
        }
    }
}
