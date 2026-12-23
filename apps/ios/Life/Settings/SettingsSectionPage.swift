import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// A `read_settings` section this app has no area for: its settings as Life sends them, so none is ever out of reach.
struct SettingsSectionPage: View {
    let id: String
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: view?.sections.first { $0.id == id }?.title ?? "Settings", ask: .home) {
            if let view {
                if let words = view.macStepWords, !view.macSteps(in: id).isEmpty {
                    MacStepRows(steps: view.macSteps(in: id), words: words)
                }
                ForEach(instructions.value?.defaults?.filter { $0.section == id } ?? []) { row in
                    LiveSettingRow(setting: row.setting, instruction: row.pick)
                }
                ForEach(view.settings(in: id).filter { isVisibleSetting($0, view: view) }) { setting in
                    LiveSettingRow(setting: setting) { door.openSettings(.value(setting.key)) }
                }
            } else {
                ReadWait(state: settings[""])
            }
        }
    }
}
