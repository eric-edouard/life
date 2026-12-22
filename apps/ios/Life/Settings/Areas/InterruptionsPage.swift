import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// When Life may interrupt him: the one choice, what reached his lock screen yesterday, then his exceptions in words.
struct InterruptionsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: InterruptionLevel?
    /// The level he slid to on this visit: yesterday as it would have treated it. Nil: yesterday as it was.
    @State private var picked: InterruptionLevel?
    @State private var failure: String?
    @State private var yesterday: YesterdayNotifications?

    var body: some View {
        let view = life.settings.value
        let level = pending ?? .now(in: view)
        SettingsPageScaffold(
            title: SettingsArea.interruptions.title, question: "When can Life interrupt you?", ask: .interruptions
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    let choices = InterruptionLevel.all(in: view)
                    if choices.isEmpty {
                        ReadWait(state: life.settings)
                    } else {
                        ChoiceSelector(
                            label: "When Life can interrupt you",
                            choices: choices.map { ($0, $0.title) }, selection: level,
                            choose: choose
                        )
                        .disabled(life.isOutOfReach)
                    }
                    if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
                }
                if let yesterday, !yesterday.notifications.isEmpty {
                    YesterdayFigure(
                        yesterday: yesterday, other: picked.flatMap { YesterdayAtLevel(yesterday, at: $0) },
                        words: heldWords)
                } else if let level, level.openness != nil {
                    InterruptionExample(level: level)
                }
                OwnWordsList(
                    title: "Exceptions", addTitle: "Add exception", addID: AID.exceptionAdd,
                    empty: "Nothing yet. Tell Life when to act differently.",
                    lines: lines.filter(\.isException).sorted { $0.at > $1.at }, detail: detail
                ) {
                    door.open(.settingsAsk(.exception))
                }
            }
            if let level { SettingsAside(text: level.rest) }
            SettingsRowButton(
                title: "More", detail: "Alerts, notification wording",
                id: AID.settingsMore(SettingsArea.interruptions.rawValue)
            ) {
                door.openSettings(.more(.interruptions))
            }
        }
        .onChange(of: InterruptionLevel.now(in: view)) { pending = nil }
        .task {
            async let settings: Void = life.refreshSettings()
            async let instructions: Void = life.refreshInstructions()
            async let day = life.readYesterday()
            let read = await day
            Motion.animate { yesterday = read }
            _ = await (settings, instructions)
        }
    }

    private var lines: [Instruction] { life.instructions.value?.groups.flatMap(\.lines) ?? [] }

    private func heldWords(_ id: String) -> String? { life.instructions.value?.instruction(id)?.ownWords }

    /// What it held yesterday when Life noted it, else where and until when it holds.
    private func detail(_ line: Instruction) -> String? {
        let held = yesterday?.notifications.count { $0.heldBy?.contains(line.id) == true } ?? 0
        return held > 0 ? "Held \(held) yesterday" : line.status
    }

    private func choose(_ level: InterruptionLevel) {
        guard let setting = InterruptionLevel.setting(in: life.settings.value),
            level != pending ?? .now(in: life.settings.value)
        else { return }
        (pending, picked, failure) = (level, level, nil)
        Task {
            failure = await life.changeSetting(setting, to: .string(level.value), confirmed: false)
            pending = nil
            if failure != nil { picked = nil }
        }
    }
}

/// What really reached him yesterday, the rest dimmed; or, once he slides the choice, which of those the level he
/// chose would have let through.
private struct YesterdayFigure: View {
    let yesterday: YesterdayNotifications
    let other: YesterdayAtLevel?
    let words: (String) -> String?

    /// More than this and the lock screen stops being a picture: the newest show, the rest are counted.
    private static let drawn = 6

    var body: some View {
        let notices = other.map { $0.cards.map(notice) } ?? cards.map(real)
        let pushed = notices.count { $0.isShown }
        let figure = other?.words ?? (pushed == 1 ? "1 notification" : "\(pushed) notifications")
        let waiting = notices.count - pushed
        let side = waiting > 0 ? "\(waiting) waiting quietly" : nil
        // One that neither came through nor was held by an exception only counts. One that did come through stays in
        // its place, dimmed, when the choice he slid to would keep it.
        let drawn = zip(notices, cards).filter { $0.isShown || $0.reason != nil || $1.result == .pushed }.map { $0.0 }
        ExampleFigure(
            caption: other == nil ? "Yesterday" : "With this choice", figure: figure, side: side,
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
        (1, "Dentist needs a yes by noon", "08:40"), (3, "A parcel arrives today", "10:40"),
        (2, "Rent is due tomorrow", "14:30"), (1, "Your train leaves 2 hours early", "18:20"),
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
