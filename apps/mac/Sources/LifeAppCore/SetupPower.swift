import Foundation
import LifeAppWire

public enum PowerMode: String, Sendable {
    case pluggedIn = "plugged-in"
    case closedLid = "closed-lid"
    case off
}

extension Setup {
    public var powerMode: PowerMode? {
        if let powerPick { return powerPick }
        guard let hostPower else { return nil }
        if !hostPower.isWanted { return .off }
        if hostPower.isPluggedInOnly || hostPower.hasBattery == false { return .pluggedIn }
        // Never silently downgrade a saved closed-lid choice when hardware or approval is unknown.
        return canChooseClosedLid && hostPower.isGranted ? .closedLid : nil
    }

    public var hasLidHold: Bool { hostPower?.isHeld == true && hostPower?.hasBattery != false }
    public var canChooseClosedLid: Bool { hostPower?.hasBattery == true }
    public var needsPowerApproval: Bool { powerMode == .closedLid && hostPower?.isGranted != true }

    func readPower() async {
        let status = await readAnswer(
            ["settings", "never-sleep", "status"], as: MacPowerStatus.self, operation: .settings)
        guard step == .power else { return }
        hostPower = status
        if !canChooseClosedLid && powerPick == .closedLid { powerPick = nil }
        if status == nil || (powerMode == nil && status?.hasBattery == nil) {
            saveWhy = "Life couldn’t check your Mac’s current sleep settings."
        }
    }

    public func choosePower(_ mode: PowerMode) {
        guard !isSavingPower, mode != .closedLid || canChooseClosedLid else { return }
        powerPick = mode
        saveWhy = nil
    }

    public func submitPower() async {
        guard step == .power, closingState == nil, !isSavingPower, let mode = powerMode else { return }
        guard powerPick != nil else {
            advance()
            return
        }
        isSavingPower = true
        defer { isSavingPower = false }
        let ran = await host.run(["settings", "never-sleep", mode.rawValue])
        guard step == .power, powerPick == mode else { return }
        guard case .success(let answer) = HelperRead.parse(NeverSleepGranted.self, code: ran.code, out: ran.out) else {
            saveWhy = "Life couldn’t confirm the change. Check your Mac’s sleep settings and try again."
            return
        }
        guard answer.granted else {
            powerPick = nil
            saveWhy = "No change made. Choose Awake while plugged in to skip administrator approval."
            return
        }
        advance()
    }
}
