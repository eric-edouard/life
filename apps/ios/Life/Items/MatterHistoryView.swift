import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// A matter's full history pushed through `OutsideThread.matterHistory`: steps, his words, evidence with quotes and
/// audio, what it waits for, its worker with its external link, and how it closed with its proof — one newest-first
/// list with days on the left. Never shows an agent's prompt title, a branch name, a tool name or an id.
struct MatterHistoryView: View {
    let presentation: MatterPresentation
    @Environment(LifeReachability.self) private var reachability
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(\.openURL) private var openURL
    @Environment(\.calendar) private var calendar

    private var matter: Matter? { matters[presentation.matterId].value }

    var body: some View {
        PageShell {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                Text("History")
                    .font(.settingsTitle)
                    .foregroundStyle(Palette.fg)
                    .accessibilityAddTraits(.isHeader)

                if let matter {
                    let entries = Self.entries(of: matter)
                    if entries.isEmpty {
                        Text("No history yet.")
                            .font(.body15)
                            .foregroundStyle(Palette.muted)
                    } else {
                        let days = Self.days(of: entries)
                        let hasAnyDay = days.contains { $0.day != nil }
                        LabelledRows(count: days.count, hasLabels: hasAnyDay, alignment: .topLeading) { n in
                            if let day = days[n].day {
                                DayNumeral(day: day)
                            } else {
                                Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                            }
                        } words: { n in
                            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                                ForEach(days[n].entries) { entryView($0, matter: matter) }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private enum Entry: Identifiable {
        case closed(Matter.Closed, sortAt: Date, day: PersonNow.Top.Day)
        case watch(Matter.Watch, sortAt: Date, day: PersonNow.Top.Day?)
        case worker(name: String, status: String, url: URL?, sortAt: Date, day: PersonNow.Top.Day?)
        case step(MatterStep, sortAt: Date, day: PersonNow.Top.Day)
        case told(Matter.Told, index: Int, sortAt: Date, day: PersonNow.Top.Day)
        case evidence(Matter.EvidenceSource, index: Int, sortAt: Date, day: PersonNow.Top.Day)

        var id: String {
            switch self {
            case .closed: "closed"
            case .watch: "watch"
            case .worker: "worker"
            case .step(let s, _, _): "step-\(s.ref)"
            case .told(_, let i, _, _): "told-\(i)"
            case .evidence(_, let i, _, _): "evidence-\(i)"
            }
        }

        var sortAt: Date {
            switch self {
            case .closed(_, let d, _), .watch(_, let d, _), .worker(_, _, _, let d, _),
                .step(_, let d, _), .told(_, _, let d, _), .evidence(_, _, let d, _):
                d
            }
        }

        var day: PersonNow.Top.Day? {
            switch self {
            case .closed(_, _, let d), .step(_, _, let d), .told(_, _, _, let d), .evidence(_, _, _, let d): d
            case .watch(_, _, let d), .worker(_, _, _, _, let d): d
            }
        }
    }

    private static func entries(of matter: Matter) -> [Entry] {
        var list: [Entry] = []
        if let closed = matter.closed {
            list.append(.closed(closed, sortAt: closed.at, day: PersonNow.Top.Day(date: closed.at)))
        }
        if let watch = matter.watch {
            let day = watch.until.map { PersonNow.Top.Day(date: $0) }
            list.append(.watch(watch, sortAt: watch.until ?? .distantFuture, day: day))
        }
        if let name = matter.workerDisplayName, let status = matter.workerStatusLine {
            let since = matter.worker?.statusSince
            list.append(
                .worker(
                    name: name, status: status, url: matter.workerExternalURL,
                    sortAt: since ?? .distantFuture, day: since.map { PersonNow.Top.Day(date: $0) }
                ))
        }
        for step in matter.steps {
            let day = PersonNow.Top.Day(isoDay: step.day) ?? PersonNow.Top.Day(date: step.at)
            list.append(.step(step, sortAt: step.at, day: day))
        }
        for (i, entry) in matter.told.enumerated() {
            list.append(.told(entry, index: i, sortAt: entry.at, day: PersonNow.Top.Day(date: entry.at)))
        }
        for (i, source) in matter.sources.enumerated() {
            list.append(.evidence(source, index: i, sortAt: source.at, day: PersonNow.Top.Day(date: source.at)))
        }
        return list.sorted { $0.sortAt > $1.sortAt }
    }

    /// Each day once, with what happened on it close together: a quote sits under the step it proves. Every entry still says its day to VoiceOver.
    private static func days(of entries: [Entry]) -> [(day: PersonNow.Top.Day?, entries: [Entry])] {
        entries.reduce(into: []) { days, entry in
            if let last = days.indices.last, days[last].day == entry.day {
                days[last].entries.append(entry)
            } else {
                days.append((entry.day, [entry]))
            }
        }
    }

    @ViewBuilder private func entryView(_ entry: Entry, matter: Matter) -> some View {
        switch entry {
        case .closed(let closed, _, let day):
            let ended = closed.ending == .dropped ? "Dropped" : GlanceCopy.done
            let title = closed.proof == .owner ? "\(ended) on your word" : ended
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                RowWords(title: title, text: formatted(closed.at))
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(day.spoken()). \(title)")
                MatterProof(closed: closed)
            }
        case .watch(let watch, _, let day):
            let detail = [
                watch.who.map { "From \($0)" },
                watch.until.map { "Life looks again \(formatted($0))" },
            ].compactMap(\.self).joined(separator: " · ")
            RowWords(title: watch.expects, text: detail)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    [day?.spoken(), watch.expects, detail.isEmpty ? nil : detail]
                        .compactMap(\.self).joined(separator: ". "))
        case .worker(let name, let status, let url, _, let day):
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                RowWords(title: name, text: status)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel([day?.spoken(), name, status].compactMap(\.self).joined(separator: ". "))
                if let url {
                    Button {
                        openURL(url)
                    } label: {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Text(url.host ?? "Open link")
                                .font(.heading)
                            Glyph(.open, size: 12)
                        }
                        .foregroundStyle(Palette.ai)
                        .frame(minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
        case .step(let step, _, let day):
            MatterStepRow(step: step, showsDay: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(
                    [
                        day.spoken(), step.ending == nil ? nil : GlanceCopy.done, step.text,
                        step.quote.isEmpty ? nil : step.quote, step.with?.name, step.when,
                    ].compactMap(\.self).joined(separator: ". "))
        case .told(let told, _, _, let day):
            let time = clockTime(told.at)
            let subtitle = told.kind == "redraft" ? "Redraft · \(time)" : time
            RowWords(title: told.words, text: subtitle)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(day.spoken()). \(told.words)")
        case .evidence(let source, _, _, let day):
            MatterEvidenceRow(source: source, spokenDay: day.spoken(), formatTime: clockTime)
        }
    }

    private func formatted(_ date: Date) -> String { date.relativeDay(now: reachability.now(), withTime: true) }
    private func clockTime(_ date: Date) -> String { date.clock(in: calendar.timeZone) }
}
