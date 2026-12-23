import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAlert {
    /// What the card says, its one fix and its one way out (nil: none).
    struct Words: Equatable {
        let title: String
        let line: String
        let fix: String
        var wayOut: String?
    }

    /// Nil for what has no card yet.
    var words: Words? {
        switch self {
        case .offline:
            Words(
                title: PhoneCopy.offline, line: "Your iPhone has no internet. This goes away by itself.",
                fix: "Try again")
        case .outOfReach:
            Words(
                title: "Can’t reach your computer",
                line: "Check that it is awake and online. This goes away by itself.", fix: "Try again")
        case .memoryAIStopped(let why):
            Words(
                title: "Memory AI isn’t working", line: why ?? "Nothing new reaches your memory.", fix: "Open Memory AI"
            )
        case .accessGone:
            Words(
                title: "Life can’t read everything", line: "It needs Full Disk Access on your computer.",
                fix: "Allow access")
        case .backupStopped:
            Words(title: "Backup stopped", line: "Nothing new is copied.", fix: "Fix backup", wayOut: "Go without")
        case .signedOut(_, let name):
            Words(
                title: "\(name) is signed out", line: "Life can’t read or send its messages.", fix: "Sign in",
                wayOut: "Stop using \(name)")
        case .pendantFull:
            Words(
                title: "Your pendant is full", line: "Recording has stopped. Keep Life open near it to empty it.",
                fix: "See pendant")
        case .noBackup:
            Words(
                title: "No backup yet", line: "If your computer breaks, your memory is lost.", fix: "Set up backup",
                wayOut: "Go without")
        case .canSleep:
            Words(
                title: "Your computer can still fall asleep", line: "Life stops while it sleeps.",
                fix: "Keep it awake", wayOut: "Let it sleep")
        case .setupUnfinished: nil
        }
    }
}

/// The red "!" of what needs him. Spoken by what it marks.
struct SettingsAlertMark: View {
    let size: CGFloat

    var body: some View {
        Text(verbatim: "!").font(size > Metrics.Settings.alertBadge ? .header : .heading).foregroundStyle(Palette.on)
            .dynamicTypeSize(.large)
            .frame(width: size, height: size)
            .background(Palette.flag, in: .circle)
            .accessibilityHidden(true)
    }
}

/// The one thing that needs him now: what it is, its fix, and a way out that changes the setting itself.
struct SettingsAlertCard: View {
    let alert: SettingsAlert
    @Environment(LifeStore.self) private var life
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.dynamicTypeSize) private var size
    @State private var running: Act?
    @State private var said: String?
    @State private var failure: String?

    private enum Act { case fix, wayOut }

    var body: some View {
        if let words = alert.words {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    SettingsAlertMark(size: Metrics.Settings.alertMark)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(words.title).font(.rowTitle).foregroundStyle(Palette.fg)
                            .accessibilityAddTraits(.isHeader)
                        Text(said ?? words.line).font(.body15).foregroundStyle(Palette.muted)
                        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
                answers(words)
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Needs you")
            .accessibilityIdentifier(AID.settingsAlert)
        }
    }

    private func answers(_ words: SettingsAlert.Words) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout {
            if let wayOut = words.wayOut {
                Button(wayOut, action: leave)
                    .buttonStyle(.pill(.quiet, size: .row, isBusy: running == .wayOut))
                    .accessibilityIdentifier(AID.settingsAlertWayOut)
            }
            Button(running == .fix && isReaching ? "Trying" : words.fix, action: fix)
                .buttonStyle(.pill(.filled, size: .row, isBusy: running == .fix))
                .accessibilityIdentifier(AID.settingsAlertFix)
        }
        .disabled(running != nil)
    }

    private var isReaching: Bool { alert == .outOfReach || alert == .offline }

    private func fix() {
        switch alert {
        case .offline, .outOfReach:
            run(.fix) {
                await life.refresh()
                return life.isOutOfReach ? "Still no answer." : nil
            }
        case .memoryAIStopped: door.openSettings(.ai(.memory))
        case .accessGone: finishAtComputer("permission:full_disk_access")
        case .backupStopped, .noBackup: finishAtComputer("backup")
        case .canSleep: finishAtComputer("power")
        case .signedOut(let source, let name): door.openSettings(.reconnectNetwork(source: source, label: name))
        case .pendantFull: door.open(.pendant)
        case .setupUnfinished: break
        }
    }

    /// Opens the step on his computer, where alone it can be finished. `FinishAtComputer` takes this one's place.
    private func finishAtComputer(_ step: String) {
        run(.fix) {
            let why = await life.openMacSetupStep(step)
            if why == nil { said = "Open on your computer. Finish it there." }
            return why
        }
    }

    private func leave() {
        switch alert {
        case .canSleep:
            turnOff(
                "host.neverSleep", said: "Your computer can sleep. Life pauses with it.", mark: .moon,
                off: { _ in .bool(false) }, back: { _ in .bool(true) })
        case .backupStopped:
            ask(
                "Turn off backup?", "If your computer breaks, everything in Life that wasn’t copied is lost.",
                "Turn off"
            ) { turnOffBackup(back: .bool(true)) }
        case .noBackup:
            // Never set up, it can't be turned on by an Undo: his choice is forgotten, and he is asked again.
            ask("Go without a backup?", "If your computer breaks, everything in Life is lost.", "Go without") {
                turnOffBackup(back: .null)
            }
        case .signedOut(let source, let name):
            ask(
                "Stop using \(name)?",
                "Life no longer reads or sends \(name) messages. What it already knows stays. Turn it on again in Data sources.",
                "Stop using it"
            ) {
                turnOff(
                    "sources", said: "Life stopped using \(name)", mark: .bubble,
                    off: { $0.with(.string(source), isIn: false) }, back: { $0.with(.string(source), isIn: true) })
            }
        case .offline, .outOfReach, .memoryAIStopped, .accessGone, .pendantFull, .setupUnfinished: break
        }
    }

    private func ask(_ title: String, _ message: String, _ action: String, then act: @escaping () -> Void) {
        door.open(.confirm(.init(title: title, message: message, action: action, isDestructive: true, act: act)))
    }

    private func turnOffBackup(back: SettingValue) {
        turnOff("backup", said: "Backup is off", mark: .computer, off: { _ in .bool(false) }, back: { _ in back })
    }

    /// The setting itself changed, then said in a toast whose Undo puts it back.
    private func turnOff(
        _ key: String, said: String, mark: Glyph.Mark, off: @escaping (SettingValue) -> SettingValue,
        back: @escaping (SettingValue) -> SettingValue
    ) {
        run(.wayOut) {
            guard let setting = settings.value?.setting(key) else { return SettingSaves.unread }
            let saved = await life.changeSetting(setting, confirmed: true, by: off)
            guard saved == .saved else { return saved.refusal }
            let subject = Toast.Subject.notice("settings-\(key)")
            let undo = Toast.Action(label: GlanceCopy.undo) { [life, toasts] in
                toasts.withdraw(subject)
                Task {
                    if let why = await life.changeSetting(setting, confirmed: true, by: back).refusal {
                        toasts.post(
                            Toast(mark: .alert, title: "Undo didn’t work", more: why), about: subject,
                            stay: .seconds(DraftTaps.undoSeconds))
                    }
                    await life.refreshIntegrations()
                }
            }
            toasts.post(
                Toast(mark: mark, title: said, action: undo), about: subject, stay: .seconds(DraftTaps.undoSeconds))
            await life.refreshIntegrations()
            return nil
        }
    }

    /// Runs one act at a time; what it returns is why it didn't work.
    private func run(_ act: Act, _ work: @escaping () async -> String?) {
        (running, failure) = (act, nil)
        Task {
            failure = await work()
            running = nil
        }
    }
}
