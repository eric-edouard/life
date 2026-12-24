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
