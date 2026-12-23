import LifeReadState
import LifeWire
import LifeUI
import SwiftUI

/// A `SettingRow` that writes: his change shows at once and goes through `change_setting` (after "Are you sure?" when
/// its rules ask), then Life's read; a refusal shows Life's reason under it and the value goes back.
struct LiveSettingRow: View {
    let setting: Setting
    var look = SettingRow.Look.full
    var open: () -> Void = {}
    /// His defaults write one instruction after the shared confirmation, before showing the optimistic pick.
    var instruction: ((SettingValue) -> InstructionRequest?)?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var pending: SettingValue?
    @State private var failure: String?

    var body: some View {
        SettingRow(
            setting: setting, value: pending ?? setting.value, failure: failure, look: look, change: change,
            showInfo: { door?.open(.settingInfo($0)) }, open: open
        )
        .disabled(life.isOutOfReach)
        // An older pick landing while a newer one waits leaves the newer one shown.
        .onChange(of: setting.value) { _, now in if now == pending { pending = nil } }
    }

    private func change(_ value: SettingValue) {
        let shown = value == .null ? setting.default : value
        guard shown != (pending ?? setting.value) else { return }
        if let instruction {
            // It replaces the line his last pick wrote, so that one has to land first.
            guard pending == nil, let request = instruction(value) else { return }
            (pending, failure) = (shown, nil)
            Task {
                failure = await life.applyOwnerInstruction(request)
                pending = nil
            }
        } else {
            door.change(setting, to: value) { confirmed in
                (pending, failure) = (shown, nil)
                Task {
                    let save = await life.changeSetting(setting, to: value, confirmed: confirmed)
                    // A newer pick is on its way: this one's end says nothing about it.
                    guard save != .passed, pending == nil || pending == shown else { return }
                    (pending, failure) = (nil, save.refusal)
                }
            }
        }
    }
}
