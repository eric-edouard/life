import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// When Life may interrupt him: the one choice, what reached his lock screen yesterday, then his exceptions in words.
struct InterruptionsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<InstructionsView>.self) private var instructionsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(\.scenePhase) private var scenePhase
    @State private var pending: InterruptionLevel?
    /// The level he slid to on this visit: yesterday as it would have treated it. Nil: yesterday as it was.
    @State private var picked: InterruptionLevel?
    @State private var failure: String?
    /// Counts his picks, so an older one of the same level is not taken for the newest.
    @State private var picks = 0
    @State private var yesterday: YesterdayNotifications?

    var body: some View {
        let view = settingsRead.value
        let level = pending ?? .now(in: view)
        PicturePage(
            title: SettingsArea.interruptions.title, subtitle: "When can Life interrupt you?", isWide: true,
            place: .interruptions
        ) {
            if let onboarding { NotificationsOffRow(permissions: onboarding.permissions) }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                let choices = InterruptionLevel.all(in: view)
                if choices.isEmpty {
                    ReadWait(state: settingsRead[""])
                } else {
                    ChoiceSelector(
                        label: "When Life can interrupt you",
                        choices: choices.map { ($0, $0.title) }, selection: level,
                        choose: choose
                    )
                    .disabled(life.isOutOfReach)
                }
                SettingsFailure(text: failure)
            }
        } picture: {
            Group {
                if let yesterday, !yesterday.notifications.isEmpty {
                    let there = level.flatMap { YesterdayAtLevel(yesterday, at: $0) }
                    YesterdayFigure(
                        yesterday: yesterday, other: there?.isAsItWas == true ? nil : there,
                        isUnanswered: picked != nil && there == nil, words: heldWords)
                } else if let level, level.openness != nil {
                    InterruptionExample(level: level)
                }
            }
            .padding(.bottom, Metrics.Spacing.s)
        } choices: {
            OwnWordsList(
                title: "Exceptions", addTitle: "Add exception", addID: AID.exceptionAdd,
                empty: "Nothing yet. Tell Life when to act differently.",
                lines: lines.filter(\.isException).sorted { $0.at > $1.at }, detail: detail
            ) {
                door.open(.settings(.ask(.exception)), zoom: .system)
            }
            if let level { SettingsAside(text: level.rest) }
            SettingsRowButton(
                title: "Message notifications",
                detail: MessageNotificationsState.summary(networks: life.messagingNetworks, in: view),
                zooming: { door.openSettings(.messageNotifications, zoom: .from($0)) }
            )
            if let sounds = view?.setting(SettingsMap.notificationSounds) {
                SettingsRowButton(
                    title: sounds.label, detail: "What each notification sounds like",
                    zooming: { door.openSettings(.notificationSounds, zoom: .from($0)) }
                )
            }
            namedPlaceRow { NamedPlaceRow(area: .interruptions) }
        }
        .onChange(of: InterruptionLevel.now(in: view)) { _, now in if now == pending { pending = nil } }
        .task {
            async let settings: Void = life.refreshSettings()
            async let instructions: Void = life.refreshInstructions()
            async let networks: Void = life.refreshNetworks()
            async let day = life.readYesterday()
            let read = await day
            Motion.animate { yesterday = read }
            _ = await (settings, instructions, networks)
        }
        // Read again when he comes back from iPhone Settings.
        .task(id: scenePhase) { if scenePhase == .active { await onboarding?.permissions.refresh() } }
    }

    private var lines: [Instruction] { instructionsRead.value?.groups.flatMap(\.lines) ?? [] }

    private func heldWords(_ id: String) -> String? { instructionsRead.value?.line(id)?.text }

    /// What it held yesterday when Life noted it, else the list says how it stands.
    private func detail(_ line: Instruction) -> String? {
        let held = yesterday?.notifications.count { $0.heldBy?.contains(line.id) == true } ?? 0
        return held > 0 ? "Held \(held) yesterday" : nil
    }

    private func choose(_ level: InterruptionLevel) {
        guard let setting = InterruptionLevel.setting(in: settingsRead.value),
            level != pending ?? .now(in: settingsRead.value)
        else { return }
        (pending, picked, failure) = (level, level, nil)
        picks += 1
        let mine = picks
        Task {
            let save = await life.changeSetting(setting, to: .string(level.value), confirmed: false)
            // A newer pick is his answer now: this one's end says nothing about it.
            guard mine == picks else { return }
            (pending, failure) = (nil, save.refusal)
            if save.refusal != nil { picked = nil }
        }
    }
}

/// iOS keeps Life from notifying him, whatever he picks under it, and the way to turn that on. Nothing while it can.
struct NotificationsOffRow: View {
    let permissions: PermissionsStore

    var body: some View {
        let status = permissions.notifications
        if let line = PhoneAccess.notificationsOff(status, in: DestinationCopy.settings) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                SettingsFactRow(title: PhoneAccess.notifications.title, detail: line, isFlagged: true) {
                    if status == .notAsked {
                        GlassKey(
                            title: PhoneAccess.notifications.allow,
                            isDisabled: permissions.asks[.notifications] == .saving,
                            action: ask)
                    } else {
                        GlassKey(title: "Open Settings") { openNotificationSettings() }
                    }
                }
                if case .refused(let why)? = permissions.asks[.notifications] { SettingsFailure(text: why) }
            }
            .padding(.bottom, Metrics.Spacing.l)
        }
    }

    private func ask() {
        // Ask for notifications only; Focus is requested separately when chosen.
        Task { await permissions.ask(.notifications, pick: 1) }
    }
}

/// What really reached him yesterday, the rest dimmed; or, when the level now would have treated it otherwise, which of
/// those it would have let through.
private struct YesterdayFigure: View {
    let yesterday: YesterdayNotifications
    let other: YesterdayAtLevel?
    /// He chose a level Life can't answer for: the caption says this is yesterday as it was.
    let isUnanswered: Bool
    let words: (String) -> String?

    /// More than this and the lock screen stops being a picture: the newest show, the rest are counted.
    private static let drawn = 6

    var body: some View {
        let notices = other.map { $0.cards.map(notice) } ?? cards.map(real)
        let pushed = notices.count { $0.isShown }
        let figure = other?.words ?? YesterdayAtLevel.words(pushed)
        let waiting = notices.count - pushed
        let side = waiting > 0 ? "\(waiting) waiting quietly" : nil
        // One that neither came through nor was held by an exception only counts. One that did come through stays in
        // its place, dimmed, when the choice he slid to would keep it.
        let drawn = zip(notices, cards).filter { $0.isShown || $0.reason != nil || $1.result == .pushed }.map { $0.0 }
        ExampleFigure(
            caption: other != nil
                ? "Yesterday, with this choice" : isUnanswered ? "Yesterday, as it really was" : "Yesterday",
            figure: figure, side: side,
            spoken: "\(figure)\(other == nil ? " from Life" : "")\(side.map { ", \($0)" } ?? "")."
        ) {
            LockScreenPicture(notices: Array(drawn.suffix(Self.drawn)), earlier: max(0, drawn.count - Self.drawn))
        }
    }

    private var cards: [YesterdayNotifications.Notification] {
        other?.cards.map { $0.notification } ?? yesterday.notifications.sorted { $0.at < $1.at }
    }

    private func real(_ item: YesterdayNotifications.Notification) -> LockScreenNotice {
        let isPushed = item.result == .pushed
        return LockScreenNotice(
            title: item.title, time: time(item), isShown: isPushed,
            reason: isPushed ? nil : item.heldBy?.lazy.compactMap(words).first.map { "Held: \($0)" })
    }

    private func notice(_ card: YesterdayAtLevel.Card) -> LockScreenNotice {
        LockScreenNotice(title: card.notification.title, time: time(card.notification), isShown: card.isPushed)
    }

    private func time(_ item: YesterdayNotifications.Notification) -> String {
        item.at.formatted(.dateTime.hour().minute())
    }
}

/// A made-up day, always labelled, until Life has a real one to show.
struct InterruptionExample: View {
    let level: InterruptionLevel

    private static let day: [(openness: Int, title: String, time: String)] = [
        (1, "Dentist needs a yes by noon", "08:40"), (2, "Rent is due tomorrow", "14:30"),
        (1, "Your train leaves 2 hours early", "18:20"),
        (0, "Robin can’t come on Sunday", "19:50"),
    ]

    var body: some View {
        let shown = Self.day.filter { $0.openness <= level.openness ?? 0 }
        ExampleFigure(
            caption: "Example",
            spoken:
                "On \(level.title), a day could bring \(shown.map(\.title).joined(separator: ", "))."
        ) {
            LockScreenPicture(notices: shown.map { LockScreenNotice(title: $0.title, time: $0.time) })
        }
    }
}

#if DEBUG
    #Preview("Notifications: off, not asked") {
        VStack(spacing: Metrics.Spacing.xl) {
            NotificationsOffRow(permissions: PermissionsStore(notifications: .off))
            NotificationsOffRow(permissions: PermissionsStore(notifications: .notAsked))
        }
        .padding(Metrics.gutter)
        .background(Palette.bg)
    }
#endif
