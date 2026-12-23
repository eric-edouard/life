import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAlert {
    /// What the card says, and its one way out that changes a setting (nil: none).
    struct Words: Equatable {
        let title: String
        var line: String
        var wayOut: String?
    }

    /// - Parameter window: its window waiting on the computer (`windowWaiting`).
    func words(lastSeen: Date? = nil, window: FinishStage.State? = nil) -> Words {
        var words = words(lastSeen: lastSeen)
        if let window {
            words.line =
                window == .locked
                ? "Unlock your computer there. Life’s window is waiting." : "Life’s window is open on your computer."
        }
        return words
    }

    private func words(lastSeen: Date?) -> Words {
        switch self {
        case .offline: Words(title: "This iPhone is offline", line: "Life comes back as soon as you’re online.")
        case .outOfReach:
            Words(
                title: "Can’t reach your computer",
                line: "It may be asleep or offline." + (lastSeen.map { " Last seen \($0.moment)." } ?? ""))
        case .memoryAIStopped(.usedUp(let name, let until)):
            Words(
                title: "Life can’t learn right now",
                line: "\(name) is used up until \(until.moment). Nothing new is added to your memory.")
        case .memoryAIStopped(.signedOut(let name)):
            Words(
                title: "Life can’t learn right now", line: "\(name) is signed out. Nothing new is added to your memory."
            )
        case .memoryAIStopped(.other(let why)):
            Words(title: "Life can’t learn right now", line: why ?? "Nothing new is added to your memory.")
        case .accessGone:
            Words(title: "Life can’t read your messages", line: "Your computer took back Full Disk Access.")
        case .backupStopped: Words(title: "Backup stopped", line: "Nothing new is copied.", wayOut: "Go without")
        case .signedOut(_, let name):
            Words(
                title: "\(name) is signed out", line: "Its messages don’t reach Life.", wayOut: "Stop using \(name)")
        case .pendantFull:
            Words(
                title: "Your pendant is full", line: "It stopped recording. It records again once its audio is in Life."
            )
        case .stepStopped(_, let name, let about):
            Words(title: "\(name) stopped working", line: about.map { "\($0)." } ?? "It worked before.")
        }
    }
}

extension SettingsAlert {
    /// The page it stays on, whatever he puts away.
    var home: String {
        switch self {
        case .offline, .outOfReach: "Connection"
        case .memoryAIStopped: "Memory AI"
        case .backupStopped: "Backup"
        case .signedOut: "Messaging networks"
        case .pendantFull: "Pendant"
        case .accessGone, .stepStopped: "Computer setup"
        }
    }
}

extension OutsideThreadDoor {
    /// The place a fix lands on. The pendant's own page shows the same card, with its sync.
    func open(_ landing: SettingsFix.Landing, isRepair: Bool) {
        switch landing {
        case .page(let path): openSettings(path)
        case .computerStep(let id): self.open(.setupStep(.init(id: id, isRepair: isRepair)))
        case .pairPendant: open(.pendantPair)
        case .interview: closeAll(in: .life)
        case .reach: self.open(.reachComputer)
        case .syncPendant: openSettings(.area(.pendant))
        }
    }

    /// "Remind me tomorrow", in a week or never, each with Undo.
    /// - Parameter home: the page it stays on.
    func putAway(
        _ id: String, title: String, home: String, in reminders: Binding<SettingsReminders>, toasts: Toasts
    ) {
        self.open(
            .putAway(
                .init(title: title) { choice in
                    let before = reminders.wrappedValue
                    Motion.animate { reminders.wrappedValue.putAway(id, choice, now: .now) }
                    let said =
                        switch choice {
                        case .tomorrow: "You’ll be reminded tomorrow"
                        case .inAWeek: "You’ll be reminded in a week"
                        case .never: "Never again. Find it in \(home)"
                        }
                    let subject = Toast.Subject.notice("reminder")
                    let undo = Toast.Action(label: GlanceCopy.undo) {
                        toasts.withdraw(subject)
                        Motion.animate { reminders.wrappedValue = before }
                    }
                    toasts.post(
                        Toast(mark: .bell, title: said, action: undo), about: subject,
                        stay: .seconds(DraftTaps.undoSeconds))
                }))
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

/// The ✕ in a first screen card's corner.
struct PutAwayButton: View {
    let id: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Glyph(.close, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Its mark lines up with the card's own padding, its touch area reaches past it.
        .padding([.top, .trailing], -Metrics.Spacing.m)
        .accessibilityLabel("Remind me later")
        .accessibilityIdentifier(id)
    }
}

extension View {
    /// The first screen's cards: one quiet tile, no border and no glass.
    func settingsCard(_ label: String, id: String) -> some View {
        padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .accessibilityElement(children: .contain)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
    }
}

/// The one thing that needs him now: what it is, its fix, a way out that changes the setting itself, and ✕ for later.
struct SettingsAlertCard: View {
    let alert: SettingsAlert
    /// On its own page: there is nothing to put away.
    var isOwn = false
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(Toasts.self) private var toasts
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ThreadRequests.self) private var requests
    @Environment(\.dynamicTypeSize) private var size
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @State private var running: Act?
    @State private var failure: String?

    private enum Act { case fix, wayOut }

    var body: some View {
        let window = alert.windowWaiting(in: settings.value)
        let words = alert.words(lastSeen: requests.read.loadedAt, window: window)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                SettingsAlertMark(size: Metrics.Settings.alertMark)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(words.title).font(.rowTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text(words.line).font(.body15).foregroundStyle(Palette.muted)
                    if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                if !isOwn {
                    PutAwayButton(id: AID.settingsAlertAway) {
                        door.putAway(
                            alert.id, title: words.title, home: alert.home, in: $reminders, toasts: toasts)
                    }
                }
            }
            answers(words, isOpen: window != nil)
        }
        .settingsCard("Needs you", id: AID.settingsAlert)
    }

    private func answers(_ words: SettingsAlert.Words, isOpen: Bool) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout {
            if let wayOut = words.wayOut {
                Button(wayOut, action: leave)
                    .buttonStyle(.pill(.quiet, size: .row, isBusy: running == .wayOut))
                    .accessibilityIdentifier(AID.settingsAlertWayOut)
            }
            Button(running == .fix ? "Syncing" : isOpen ? "Continue" : alert.fix.button, action: fix)
                .buttonStyle(.pill(.filled, size: .row, isBusy: running == .fix))
                .accessibilityIdentifier(AID.settingsAlertFix)
        }
        .disabled(running != nil)
    }

    private func fix() {
        guard alert.fix.landing == .syncPendant else { return door.open(alert.fix.landing, isRepair: true) }
        run(.fix) {
            await capture.syncNow()
            return capture.isPendantFull ? "Still full. Keep it near this iPhone, with Life open." : nil
        }
    }

    private func leave() {
        switch alert {
        case .backupStopped:
            door.confirmNoBackup(isStopped: true) { run(.wayOut) { await life.leaveOut(.backup(isStopped: true)) } }
        case .signedOut(let source, let name):
            door.confirmStopUsing(name) { run(.wayOut) { await life.leaveOut(.source(source, name: name)) } }
        case .offline, .outOfReach, .memoryAIStopped, .accessGone, .pendantFull, .stepStopped: break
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
