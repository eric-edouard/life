import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// When Life may interrupt him: the one choice, what reached his lock screen yesterday, then his exceptions in words.
struct InterruptionsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var pending: InterruptionLevel?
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
                    ChoiceSelector(
                        label: "When Life can interrupt you",
                        choices: InterruptionLevel.allCases.map { ($0, $0.title) }, selection: level, choose: choose
                    )
                    .disabled(life.isOutOfReach || InterruptionLevel.setting(in: view) == nil)
                    if let level {
                        Text(level.does).font(.line).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
                }
                if let yesterday, !yesterday.notifications.isEmpty {
                    YesterdayFigure(yesterday: yesterday, words: heldWords)
                } else if let level {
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
            SettingsAside(
                text:
                    "Everything is in your Inbox at once, whatever you choose. Deadlines still reach you unless an exception says otherwise. Other apps keep their own notifications."
            )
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
        (pending, failure) = (level, nil)
        Task {
            failure = await life.changeSetting(setting, to: .string(level.rawValue), confirmed: false)
            pending = nil
        }
    }
}

/// What really reached him yesterday, and what an exception held.
private struct YesterdayFigure: View {
    let yesterday: YesterdayNotifications
    let words: (String) -> String?

    /// More than this and the lock screen stops being a picture: the newest show, the rest are counted.
    private static let drawn = 6

    var body: some View {
        let all = yesterday.notifications.sorted { $0.at < $1.at }
        let notified = all.count { $0.result == .pushed }
        let waited = all.count - notified
        let notices = all.map { item in
            LockScreenNotice(
                title: item.title, time: item.at.formatted(.dateTime.hour().minute()),
                isShown: item.result == .pushed,
                reason: item.result == .pushed ? nil : item.heldBy?.lazy.compactMap(words).first.map { "Held: \($0)" })
        }.filter { $0.isShown || $0.reason != nil }
        ExampleFigure(
            caption: "Yesterday", figure: notified == 1 ? "1 notification" : "\(notified) notifications",
            side: waited > 0 ? "\(waited) in your Inbox" : nil,
            spoken:
                "\(notified == 1 ? "1 notification" : "\(notified) notifications") from Life\(waited > 0 ? ", \(waited) more only in your Inbox" : "")."
        ) {
            LockScreenPicture(notices: Array(notices.suffix(Self.drawn)), earlier: max(0, notices.count - Self.drawn))
        }
    }
}

/// A made-up day, always labelled, until Life has a real one to show.
struct InterruptionExample: View {
    let level: InterruptionLevel

    private static let day: [(level: InterruptionLevel, title: String, time: String)] = [
        (.urgent, "Dentist needs a yes by noon", "08:40"), (.everything, "A parcel arrives today", "10:40"),
        (.important, "Rent is due tomorrow", "14:30"), (.urgent, "Your train leaves 2 hours early", "18:20"),
        (.important, "Robin can’t come on Sunday", "19:50"),
    ]

    var body: some View {
        let order = InterruptionLevel.allCases
        let shown = Self.day.filter {
            (order.firstIndex(of: $0.level) ?? 0) <= (order.firstIndex(of: level) ?? 0)
        }
        ExampleFigure(
            caption: "Example",
            spoken:
                "On \(level.title), a day could bring \(shown.count) notifications: \(shown.map(\.title).joined(separator: ", "))."
        ) {
            LockScreenPicture(notices: shown.map { LockScreenNotice(title: $0.title, time: $0.time) })
        }
    }
}
