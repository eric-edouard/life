import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// The one thing in Life's own state that needs him now, always from a read.
struct SettingsProblem {
    enum Fix {
        /// A step set up on his computer, by its id.
        case onComputer(step: String, button: String)
        case page(SettingsPath, button: String)
    }

    enum Kind { case outOfReach, backup, sleep, messages }

    let kind: Kind
    let title: String
    let why: String
    /// Nil when nothing on the phone fixes it.
    var fix: Fix?

    @MainActor static func first(in life: LifeStore) -> SettingsProblem? {
        if let why = life.whyOutOfReach {
            return SettingsProblem(kind: .outOfReach, title: "Not connected", why: why)
        }
        guard let view = life.settings.value else { return nil }
        if let backup = view.macSteps.first(where: { $0.id == "backup" }), backup.status.needsHim {
            let isBroken = backup.status == .broken
            return SettingsProblem(
                kind: .backup, title: isBroken ? "Backup stopped" : "No backup yet",
                why: isBroken
                    ? "Nothing new in Life is being backed up."
                    : "If your computer breaks, everything in Life is lost.",
                fix: .onComputer(step: "backup", button: isBroken ? "Fix backup" : "Set up backup"))
        }
        if let signedOut = life.integrations.value?.phoneSignIns.first(where: { $0.needsSignIn == true }),
            let network = signedOut.network
        {
            return SettingsProblem(
                kind: .messages, title: "\(signedOut.name) stopped", why: "Life can’t read or send its messages.",
                fix: .page(.reconnectNetwork(source: network, label: signedOut.name), button: "Reconnect"))
        }
        if view.setting("host.neverSleep")?.value.isOn == true, view.hostPower?.state == "needsGrant" {
            return SettingsProblem(
                kind: .sleep, title: "Never sleep isn’t set up",
                why: "Your computer can sleep, and Life pauses with it.",
                fix: .onComputer(step: "power", button: "Finish setup"))
        }
        return nil
    }
}

/// The problem drawn, and its one fix.
struct SettingsProblemCard: View {
    let problem: SettingsProblem
    let fix: SettingsProblem.Fix
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isOpening = false
    @State private var said: String?
    @State private var failure: String?

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            picture
            Button(button, action: act).buttonStyle(.pill(.filled, isBusy: isOpening)).disabled(life.isOutOfReach)
                .accessibilityIdentifier("settings.problem.fix")
            if let words = failure ?? said {
                Text(words).font(.line).foregroundStyle(failure == nil ? Palette.muted : Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
    }

    @ViewBuilder private var picture: some View {
        BrokenLinkPicture {
            LaptopPicture(screen: problem.kind == .sleep ? .dark : .memory).frame(width: Metrics.Settings.linkedLaptop)
        } end: {
            switch problem.kind {
            case .backup: DrivePicture().frame(height: Metrics.Settings.linkedThing)
            case .sleep, .outOfReach, .messages: HandsetPicture().frame(height: Metrics.Settings.linkedThing)
            }
        }
    }

    private var button: String {
        switch fix {
        case .onComputer(_, let button), .page(_, let button): button
        }
    }

    private func act() {
        switch fix {
        case .page(let path, _): door.openSettings(path)
        case .onComputer(let step, _):
            (isOpening, failure) = (true, nil)
            Task {
                failure = await life.openMacSetupStep(step)
                isOpening = false
                if failure == nil { said = "Open on your computer. Finish it there." }
            }
        }
    }
}
