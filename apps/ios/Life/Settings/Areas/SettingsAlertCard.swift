import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

extension SettingsAlert {
    /// What the card says, and its one way out that changes a setting (nil: none).
    struct Words: Equatable {
        let title: String
        let line: String
        var wayOut: String?
    }

    var words: Words {
        switch self {
        case .offline: Words(title: PhoneCopy.offline, line: "Your iPhone has no internet. This goes away by itself.")
        case .outOfReach:
            Words(
                title: "Can’t reach your computer",
                line: "Check that it is awake and online. This goes away by itself.")
        // What no AI read stays unread, and the next run reads it (`extract.ts`).
        case .memoryAIStopped(.usedUp(let name, let until)):
            Words(
                title: "Life can’t learn right now",
                line: "\(name) is used up until \(until.moment). What comes in is kept for later.")
        case .memoryAIStopped(.signedOut(let name)):
            Words(
                title: "Life can’t learn right now", line: "\(name) is signed out. What comes in is kept for later.")
        case .memoryAIStopped(.other(let why)):
            Words(title: "Life can’t learn right now", line: why ?? "What comes in is kept for later.")
        case .accessGone:
            Words(title: "Life can’t read your messages", line: "Your computer took back Full Disk Access.")
        case .backupStopped: Words(title: "Backup stopped", line: "Nothing new is copied.", wayOut: "Go without")
        case .signedOut(_, let name):
            Words(
                title: "\(name) is signed out", line: "Its messages don’t reach Life.", wayOut: "Stop using \(name)")
        case .pendantFull:
            Words(
                title: "Your pendant is full", line: "It stopped recording. Keep Life open near it until it syncs.")
        case .stepStopped(_, let name, let about):
            Words(title: "\(name) stopped working", line: about.map { "\($0)." } ?? "It worked before.")
        }
    }
}

extension OutsideThreadDoor {
    /// The place a fix lands on. What is done on the spot has none.
    func open(_ landing: SettingsFix.Landing, opensAtOnce: Bool) {
        switch landing {
        case .page(let path): openSettings(path)
        case .computerStep(let id): open(.setupStep(.init(id: id, opensAtOnce: opensAtOnce)))
        case .pairPendant: open(.pendantPair)
        case .interview: closeAll(in: .life)
        case .tryAgain, .syncPendant: break
        }
    }

    /// "Remind me tomorrow", in a week or never.
    func putAway(_ id: String, title: String, in reminders: Binding<SettingsReminders>) {
        open(
            .putAway(
                .init(title: title) { choice in
                    Motion.animate { reminders.wrappedValue.putAway(id, choice, now: .now) }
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
    /// He went to fix it and came back, and it is still so.
    var isStill = false
    /// He leaves for the place that fixes it.
    var left: () -> Void = {}
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var size
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @State private var running: Act?
    @State private var failure: String?

    private enum Act { case fix, wayOut }

    var body: some View {
        let words = alert.words
        let why = failure ?? (isStill ? alert.fix.ifStuck : nil)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                SettingsAlertMark(size: Metrics.Settings.alertMark)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(words.title).font(.rowTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                    Text(words.line).font(.body15).foregroundStyle(Palette.muted)
                    if let why { Text(why).font(.line).foregroundStyle(Palette.flag) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                PutAwayButton(id: AID.settingsAlertAway) {
                    door.putAway(alert.id, title: words.title, in: $reminders)
                }
            }
            answers(words)
        }
        .settingsCard("Needs you", id: AID.settingsAlert)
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
            } else if alert == .outOfReach {
                // Each connection's own check, which works while the computer doesn't answer.
                Button("What to check") { door.openSettings(.phone(.connection)) }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .accessibilityIdentifier(AID.settingsAlertWayOut)
            }
            Button(running == .fix ? "Trying" : alert.fix.button, action: fix)
                .buttonStyle(.pill(.filled, size: .row, isBusy: running == .fix))
                .accessibilityIdentifier(AID.settingsAlertFix)
        }
        .disabled(running != nil)
    }

    private func fix() {
        switch alert.fix.landing {
        case .tryAgain:
            run(.fix) {
                await life.refresh()
                return life.isOutOfReach ? alert.fix.ifStuck : nil
            }
        case .syncPendant:
            run(.fix) {
                await capture.syncNow()
                return capture.isPendantFull ? alert.fix.ifStuck : nil
            }
        case .page, .computerStep, .pairPendant, .interview:
            failure = nil
            left()
            door.open(alert.fix.landing, opensAtOnce: true)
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
