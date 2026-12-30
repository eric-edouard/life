import Incidents
import LifeActions
import LifeMessaging
import LifeNavigation
import PendantProtocol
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

    /// - Parameters:
    ///   - window: its window waiting on the computer (`windowWaiting`).
    ///   - didNotHold: it is back within a week of its fix (`SettingsRepairs`).
    func words(
        lastSeen: Date? = nil, window: FinishStage.State? = nil, didNotHold: Bool = false,
        backup: ListedSetupStep? = nil, pendant: DeviceKind = .limitless
    ) -> Words {
        var words = words(lastSeen: lastSeen, backup: backup, pendant: pendant)
        if didNotHold { words.line = Self.didNotHold + words.line }
        if let window {
            words.line =
                window == .locked
                ? "Unlock your computer there. Life’s window is waiting." : "Life’s window is open on your computer."
        }
        return words
    }

    private func words(lastSeen: Date?, backup: ListedSetupStep?, pendant: DeviceKind) -> Words {
        switch self {
        case .leftTyped:
            Words(title: UnlockTrouble.leftTyped.title, line: UnlockTrouble.leftTyped.detail)
        case .offline:
            Words(title: "This \(DestinationCopy.device) is offline", line: "Life comes back as soon as you’re online.")
        case .outOfReach:
            Words(
                title: "Can’t reach your computer",
                line: "It may be asleep or offline." + (lastSeen.map { " Last seen \($0.moment)." } ?? ""))
        case .unknownPhone:
            Words(
                title: "Your computer doesn’t know this \(DestinationCopy.phone)",
                line:
                    "Your computer doesn’t know this \(DestinationCopy.phone) right now. Life keeps trying. If this stays, or you removed this \(DestinationCopy.phone), pair again."
            )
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
        case .backupStopped:
            backupAlertWords(for: backup)
        case .signedOut(_, let name, _):
            Words(
                title: "\(name) is signed out", line: "Its messages don’t reach Life.", wayOut: "Stop using \(name)")
        case .pendantFull:
            Words(title: "Your pendant is full", line: CaptureCondition.pendantFullLine(for: pendant))
        case .stepStopped(_, let name, let about):
            Words(title: "\(name) stopped working", line: about ?? "It worked before.")
        }
    }

    private func backupAlertWords(for step: ListedSetupStep?) -> Words {
        let backupWords = Self.backupWords(for: step)
        return Words(title: backupWords.title, line: backupWords.line, wayOut: "Go without")
    }
}

extension SettingsAlert {
    /// Its card says what the connection toast would.
    var isOutOfReach: Bool { self == .offline || self == .outOfReach || self == .unknownPhone }

    /// The page it stays on, whatever he puts away.
    var home: String {
        switch self {
        case .leftTyped: "Computer"
        case .offline, .outOfReach, .unknownPhone: "Connection"
        case .memoryAIStopped: "Memory AI"
        case .backupStopped: "Backup"
        case .signedOut: "Messaging networks"
        case .pendantFull: "Pendant"
        case .accessGone, .stepStopped: "Computer setup"
        }
    }

    /// When he would be reminded of it, under how long its reminder is off.
    var about: String {
        switch self {
        case .leftTyped: "While it is typed there"
        case .offline, .outOfReach: "When it can’t be reached"
        case .unknownPhone: "When your computer doesn’t know this \(DestinationCopy.phone)"
        case .memoryAIStopped: "When Life can’t learn"
        case .accessGone: "When its access is gone"
        case .backupStopped: "When backup stops"
        case .signedOut(_, let name, _): "When \(name) is signed out"
        case .pendantFull: "When it’s full"
        case .stepStopped(_, let name, _): "When \(name) stops working"
        }
    }
}

extension OutsideThreadDoor {
    /// Straight to `alert`'s fix, which remembers that he opened it.
    func fix(_ alert: SettingsAlert, in repairs: Binding<SettingsRepairs>, zoom: ZoomOrigin) {
        let didNotHold = repairs.wrappedValue.didNotHold(alert, now: .now)
        repairs.wrappedValue.open(alert, now: .now)
        open(alert.fix.landing, isRepair: true, didNotHold: didNotHold, zoom: zoom)
    }

    /// The place a fix lands on.
    func open(_ landing: SettingsFix.Landing, isRepair: Bool, didNotHold: Bool = false, zoom: ZoomOrigin) {
        switch landing {
        case .page(let path): openSettings(path, zoom: zoom)
        case .computerStep(let id):
            self.open(.setupStep(.init(id: id, isRepair: isRepair, didNotHold: didNotHold)), zoom: zoom)
        // The Pendant page with none paired is the drawn pairing page, back and all.
        case .pairPendant: openSettings(.area(.pendant), zoom: zoom)
        case .interview:
            interviewAsks += 1
            closeAll(in: .life)
        case .reach: self.open(.reachComputer, zoom: zoom)
        case .syncPendant: self.open(.pendantSheet(.sync), zoom: zoom)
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

/// The ✕ in a first screen card's corner: "Remind me tomorrow", in a week or never, each with Undo.
struct PutAwayButton: View {
    let id: String
    /// What is put off: its reminder, its words, and the page it stays on.
    let reminder: String
    let title: String
    let home: String
    @Environment(Toasts.self) private var toasts
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @State private var isOpen = false

    var body: some View {
        Button {
            isOpen = true
        } label: {
            Glyph(.close, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        // Its mark lines up with the card's own padding, its touch area reaches past it.
        .padding([.top, .trailing], -Metrics.Spacing.m)
        .accessibilityLabel("Remind me later")
        .accessibilityIdentifier(id)
        .putAwayMenu(title, isOpen: $isOpen, choose: putAway)
    }

    private func putAway(_ choice: SettingsReminders.Choice) {
        Motion.animate { reminders.putAway(reminder, choice, now: .now) }
        let said =
            switch choice {
            case .tomorrow: "You’ll be reminded tomorrow"
            case .inAWeek: "You’ll be reminded in a week"
            case .never: "Never again. Find it in \(home)"
            }
        let subject = Toast.Subject.settingsReminder
        let undo = Toast.Action(label: GlanceCopy.undo) {
            toasts.withdraw(subject)
            Motion.animate { reminders.remindAgain(reminder) }
        }
        toasts.post(
            Toast(mark: .bell, title: said, action: undo), about: subject, stay: .seconds(DraftTaps.undoSeconds))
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
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(Toasts.self) private var toasts
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ThreadRequests.self) private var requests
    @Environment(\.dynamicTypeSize) private var size
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()
    /// His way out is on its way.
    @State private var isLeaving = false
    @State private var failure: String?
    /// The toasts were told this card says it.
    @State private var isSaying = false
    @State private var zoomScope = UUID()

    var body: some View {
        let window = alert.windowWaiting(in: settings.value)
        let backup = settings.value?.setupSteps?.first { $0.id == "backup" }
        let pendant = CaptureStore.pairedKind
        let words = alert.words(
            lastSeen: requests.readConfirmedAt, window: window, didNotHold: repairs.didNotHold(alert, now: .now),
            backup: backup, pendant: pendant)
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
                // Never put off: it stays until the lock screen is safe again.
                if !isOwn && alert != .leftTyped {
                    PutAwayButton(
                        id: AID.settingsAlertAway, reminder: alert.id, title: words.title, home: alert.home)
                }
            }
            answers(words, isOpen: window != nil)
        }
        .settingsCard("Needs you", id: AID.settingsAlert)
        // Only while it is in sight: scrolled away, the toast says it again.
        .onScrollVisibilityChange(threshold: 0.5) { say(inSight: $0) }
        .onDisappear { say(inSight: false) }
    }

    private func say(inSight: Bool) {
        let says = inSight && alert.isOutOfReach
        guard says != isSaying else { return }
        isSaying = says
        toasts.outOfReachCard(isShown: says)
    }

    private func answers(_ words: SettingsAlert.Words, isOpen: Bool) -> some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout {
            if let wayOut = words.wayOut {
                Button(wayOut, action: leave)
                    .buttonStyle(.pill(.quiet, size: .row, isBusy: isLeaving))
                    .accessibilityIdentifier(AID.settingsAlertWayOut)
            }
            let fixID = zoomID(zoomScope, alert.id)
            Button(isOpen ? "Continue" : alert.fix.button) {
                if alert != .leftTyped {
                    door.fix(alert, in: $repairs, zoom: .from(fixID))
                } else if case .ready = life.unlock.state(settings.value) {
                    Task {
                        _ = await life.unlockHostOutcome()
                        // Something only the computer can allow or take away: the sheet shows it. The Computer page,
                        // where the card is its own, opens it itself.
                        if !isOwn, life.unlock.gate != nil { door.open(.computerUnlock, zoom: .from(fixID)) }
                    }
                } else {
                    // Trying again needs the key, or something only the computer can allow first.
                    door.open(.computerUnlock, zoom: .from(fixID))
                }
            }
            .buttonStyle(.pill(.filled, size: .row))
            .pageZoomSource(fixID)
            .accessibilityIdentifier(AID.settingsAlertFix)
        }
        .disabled(isLeaving)
    }

    private func leave() {
        switch alert {
        case .backupStopped:
            door.confirmNoBackup(isStopped: true) { run { await life.leaveOut(.backup) } }
        case .signedOut(let source, let name, _):
            door.confirmStopUsing(name) { run { await life.leaveOut(.source(source, name: name)) } }
        case .leftTyped, .offline, .outOfReach, .unknownPhone, .memoryAIStopped, .accessGone, .pendantFull,
            .stepStopped:
            break
        }
    }

    /// Runs his way out; what it returns is why it didn't work.
    private func run(_ work: @escaping () async -> String?) {
        (isLeaving, failure) = (true, nil)
        Task {
            failure = await work()
            isLeaving = false
        }
    }
}

/// On a thing's own page: what needs him there, the same card with the same fix, and whether he is reminded of it. What
/// he put off is still here.
struct OwnAlertCard: View {
    let thing: SettingsArea
    /// One the page draws somewhere else.
    var except: SettingsAlert?
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()

    var body: some View {
        let mine = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: SettingsReminders()
        ).alerts.filter { $0.thing == thing && $0 != except }
        if let alert = mine.first(where: { !reminders.isAway($0.id, now: .now) }) ?? mine.first {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                SettingsAlertCard(alert: alert, isOwn: true).id(alert.id)
                RemindAgain(ids: [alert.id], about: alert.about)
            }
        }
    }
}
