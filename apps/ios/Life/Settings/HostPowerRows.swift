import LifeWire
import LifeUI
import SwiftUI

/// Your Mac's live line (what never sleep is doing now, and why) and Sleep now, his tap alone after "Are you sure?".
struct HostPowerRows: View {
    let power: SettingsView.HostPower
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isSleeping = false
    @State private var failure: String?

    var body: some View {
        Part(title: "Right now") {
            RowGroup {
                Row(title: Self.title(power), detail: Self.detail(power)) { EmptyView() }
                Row(title: "Sleep now", detail: "Wakes only from the computer itself") {
                    RowButton(title: "Sleep", isBusy: isSleeping) { confirm() }
                        .accessibilityIdentifier("host.sleepNow")
                }
            }
        }
        .disabled(life.isOutOfReach)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }

    /// Whether it stays awake, in a word.
    static func title(_ p: SettingsView.HostPower) -> String {
        // Held while Life isn't holding: another app keeps it awake, and Life leaves that hold alone.
        if p.isHeld, p.state != "on" { return "Kept awake by another app" }
        return switch p.state {
        case "on": "Always on"
        case "battery": "Sleeping allowed: low battery"
        case "heat": "Sleeping allowed: too hot"
        case "needsGrant": "Never sleep needs your password on the computer"
        default: "Sleeps as usual"
        }
    }

    /// What it runs on now.
    static func detail(_ p: SettingsView.HostPower) -> String? {
        switch (p.isOnBattery, p.battery) {
        case (true, let b?): "On battery, \(b)%"
        case (false, let b?): "Plugged in, \(b)%"
        case (false, nil): "Plugged in"
        default: nil
        }
    }

    private func confirm() {
        door?.open(
            .confirm(
                .init(
                    title: "Put your computer to sleep?",
                    message: "Life, your agents and this app can’t reach it until someone wakes it where it is.",
                    action: "Sleep", isDestructive: true
                ) {
                    (isSleeping, failure) = (true, nil)
                    Task {
                        failure = await life.sleepHost()
                        isSleeping = false
                    }
                }))
    }
}
