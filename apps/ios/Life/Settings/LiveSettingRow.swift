import LifeWire
import LifeUI
import SwiftUI

struct LiveSettingRow: View {
    let setting: Setting
    var open: () -> Void = {}
    /// His defaults write one instruction after the shared confirmation, before showing the optimistic pick.
    var instruction: ((SettingValue) -> InstructionRequest?)?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: SettingValue?
    @State private var failure: String?

    var body: some View {
        SettingRow(
            setting: setting, value: pending ?? setting.value, failure: failure, change: change,
            showInfo: { door?.open(.settingInfo($0)) }, open: open
        )
        .disabled(life.isOutOfReach)
        .onChange(of: setting.value) { pending = nil }
    }

    private func change(_ value: SettingValue) {
        let shown = value == .null ? setting.default : value
        guard shown != (pending ?? setting.value) else { return }
        if let instruction {
            guard let request = instruction(value) else { return }
            door.record(request, context: .defaultMode) {
                (pending, failure) = (shown, nil)
                Task {
                    failure = await life.recordInstruction(request)
                    pending = nil
                }
            }
        } else {
            door.change(setting, to: value) { confirmed in
                (pending, failure) = (shown, nil)
                Task {
                    failure = await life.changeSetting(setting, to: value, confirmed: confirmed)
                    pending = nil
                }
            }
        }
    }
}
