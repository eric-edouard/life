import AppIntents
import CoreText
import LifeUI
import LifeWire
import SwiftUI
import UIKit
import WidgetKit

/// The one thing that needs him, on his Home Screen (`docs/design/2026-12-23-widgets`). It draws the copy the app keeps
/// (`HomeGlance`) and asks Life nothing itself. No tap here sends anything.
struct HomeWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: HomeGlance.widgetKind, provider: HomeProvider()) { HomeWidgetView(entry: $0) }
            .configurationDisplayName(GlanceCopy.life)
            .description("What’s waiting on you, or what comes next.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

nonisolated struct HomeEntry: TimelineEntry {
    let date: Date
    let glance: HomeGlance?
    var pictures: [String: CGImage] = [:]

    var shown: HomeGlance.Shown { glance?.shown(at: date) ?? .nothingRead }
}

/// An entry for each time what shows changes by itself, so the copy ages with nothing running. The app reloads it when
/// there is something new; it also looks again just before the copy would read as old.
nonisolated struct HomeProvider: TimelineProvider {
    func placeholder(in _: Context) -> HomeEntry { HomeEntry(date: .now, glance: nil) }

    func getSnapshot(in _: Context, completion: @escaping (HomeEntry) -> Void) {
        let glance = HomeGlance.store.load()
        completion(HomeEntry(date: .now, glance: glance, pictures: Self.pictures(of: glance)))
    }

    func getTimeline(in _: Context, completion: @escaping (Timeline<HomeEntry>) -> Void) {
        let now = Date.now
        let glance = HomeGlance.store.load()
        HomeGlance.store.saveDrawn(glance)
        let pictures = Self.pictures(of: glance)
        let dates = [now] + (glance?.changes(after: now) ?? [])
        completion(
            Timeline(
                entries: dates.map { HomeEntry(date: $0, glance: glance, pictures: pictures) },
                policy: glance?.looksAgain(after: now).map { TimelineReloadPolicy.after($0) } ?? .never))
    }

    /// At the size drawn: a widget has about 30 MB for everything.
    private static func pictures(of glance: HomeGlance?) -> [String: CGImage] {
        var pictures: [String: CGImage] = [:]
        for id in glance?.cards?.first.compactMap(\.face.pictureID) ?? [] where pictures[id] == nil {
            pictures[id] =
                ImageDecoding.imageNow(at: HomeGlance.picture(id), maxPixels: Metrics.HomeWidget.picturePixels)?
                .cgImage
        }
        return pictures
    }
}

struct HomeWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: HomeEntry

    var body: some View {
        Group {
            switch family {
            case .systemLarge: HomeLarge(entry: entry)
            case .systemMedium: HomeMedium(entry: entry)
            default: HomeSmall(entry: entry)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .foregroundStyle(Palette.fg)
        // A widget never scrolls or grows: one line each, but for the titles and the draft, which set their own.
        .lineLimit(1)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .environment(\.facePictures, entry.pictures)
        .widgetURL(link)
        .containerBackground(Palette.bg, for: .widget)
    }

    private var link: URL? {
        if case .card(let card) = entry.shown.lead { card.link } else { HomeLink.thread }
    }
}

private enum HomeLink {
    static let thread = URL(string: "life://open?screen=thread")
    static let work = URL(string: "life://open?screen=agent-work")
}

// MARK: The three sizes

private struct HomeSmall: View {
    let entry: HomeEntry

    var body: some View {
        let shown = entry.shown
        switch shown.lead {
        case .card(let card):
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
                    HomeFace(face: card.face, size: Metrics.Chat.rowFace, badge: Metrics.Chat.badge)
                    Spacer(minLength: 0)
                    if shown.waiting > 0 {
                        Text("+\(shown.waiting)").font(.metaStrong).foregroundStyle(Palette.muted)
                    }
                }
                Spacer(minLength: 0)
                HomeTitle(card.title, lines: 3)
                HomeAge(asOf: shown.asOf)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                HomeWords.sentence(
                    card.title, HomeWords.age(shown.asOf), shown.waiting > 0 ? "\(shown.waiting) more waiting" : nil))
        case .event(let event):
            Button(intent: OpenNextEventIntent(isForDirections: false)) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    HomeMinutes(
                        event: event, now: entry.date, step: .widgetHeadline, width: Metrics.HomeWidget.minutesSmall)
                    Spacer(minLength: 0)
                    HomeEventWords(event: event, asOf: shown.asOf)
                    if shown.waiting > 0 {
                        Text(HomeWords.waiting(shown.waiting)).font(.line).foregroundStyle(Palette.muted)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                HomeWords.sentence(
                    event.title, HomeWords.at(event), HomeWords.age(shown.asOf),
                    shown.waiting > 0 ? HomeWords.waiting(shown.waiting) : nil))
        case .nothingWaiting, .catchUp:
            HomeCalm(entry: entry, words: shown.asOf == nil ? "Nothing’s waiting." : nil)
                .accessibilityElement(children: .combine)
        }
    }
}

private struct HomeMedium: View {
    let entry: HomeEntry

    var body: some View {
        let shown = entry.shown
        switch shown.lead {
        case .card(let card):
            HStack(alignment: .top, spacing: Metrics.Spacing.l) {
                HomeFace(face: card.face, size: Metrics.HomeWidget.face, badge: Metrics.HomeWidget.badge)
                // What doesn't fit goes: first the draft's second line, then the draft.
                ViewThatFits(in: .vertical) {
                    words(card, draftLines: 2)
                    words(card, draftLines: 1)
                    words(card, draftLines: 0)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        case .event(let event):
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                    HomeMinutes(event: event, now: entry.date, step: .widgetMinutes, width: Metrics.HomeWidget.minutes)
                    Spacer(minLength: 0)
                    HomeDirections(isWide: false)
                }
                Spacer(minLength: 0)
                HomeEventButton { HomeEventWords(event: event, asOf: shown.asOf) }
            }
        case .nothingWaiting, .catchUp: HomeCalm(entry: entry)
        }
    }

    private func words(_ card: HomeGlance.Card, draftLines: Int) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            HomeTitle(card.title, lines: 2)
            HomeAge(asOf: entry.shown.asOf)
            HomeDraft(words: card.draft, lines: draftLines).padding(.top, Metrics.Spacing.s)
            Spacer(minLength: Metrics.Spacing.s)
            HomeCardButtons(card: card, entry: entry, isWide: false)
        }
    }
}

private struct HomeLarge: View {
    let entry: HomeEntry

    var body: some View {
        // What doesn't fit goes: first the draft, then the rows from the last.
        ViewThatFits(in: .vertical) {
            page(draftLines: 3, rows: 2)
            page(draftLines: 1, rows: 2)
            page(draftLines: 0, rows: 2)
            page(draftLines: 0, rows: 1)
            page(draftLines: 0, rows: 0)
        }
    }

    private func page(draftLines: Int, rows: Int) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            switch entry.shown.lead {
            case .card(let card): cardPage(card, draftLines: draftLines, rows: rows)
            case .event(let event): eventPage(event, rows: rows)
            case .nothingWaiting, .catchUp: HomeCalm(entry: entry, step: .widgetHeadline, rows: rows)
            }
            HomeAsk().padding(.top, Metrics.Spacing.row)
        }
    }

    @ViewBuilder
    private func cardPage(_ card: HomeGlance.Card, draftLines: Int, rows: Int) -> some View {
        HStack(spacing: Metrics.Spacing.content) {
            HomeFace(face: card.face, size: Metrics.HomeWidget.face, badge: Metrics.HomeWidget.badge)
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                HomeTitle(card.title, step: .widgetTitleLarge, lines: 2)
                HomeAge(asOf: entry.shown.asOf)
            }
        }
        HomeDraft(words: card.draft, lines: draftLines).padding(.top, Metrics.Spacing.m)
        HomeCardButtons(card: card, entry: entry, isWide: true)
            .padding(.top, Metrics.Spacing.content).padding(.bottom, Metrics.Spacing.s)
        HomeRows(entry: entry, most: rows)
        Spacer(minLength: 0)
    }

    @ViewBuilder
    private func eventPage(_ event: HomeGlance.Event, rows: Int) -> some View {
        HomeEventButton {
            HomeMinutes(
                event: event, now: entry.date, step: .widgetMinutesLarge, width: Metrics.HomeWidget.minutesLarge)
            HomeEventWords(event: event, asOf: entry.shown.asOf).padding(.top, Metrics.Spacing.content)
        }
        HomeDirections(isWide: true).padding(.top, Metrics.Spacing.content).padding(.bottom, Metrics.Spacing.s)
        HomeRows(entry: entry, most: rows)
        Spacer(minLength: 0)
    }
}

// MARK: Their parts

/// Nothing waits, or nothing recent enough to say so: Life's L, the sentence, and what comes next.
private struct HomeCalm: View {
    let entry: HomeEntry
    /// A shorter sentence, where the usual one is too long.
    var words: String?
    var step: TypeStep = .widgetTitle
    /// In large, what comes next is rows; elsewhere one line.
    var rows: Int?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Glyph(.life, size: Metrics.HomeWidget.mark)
            if rows == nil { Spacer(minLength: Metrics.Spacing.xs) }
            HomeTitle(sentence, step: step, lines: 3).padding(
                .top, rows == nil ? Metrics.Spacing.zero : Metrics.Spacing.xl)
            if let rows {
                Spacer(minLength: 0)
                HomeRows(entry: entry, most: rows)
            } else if let event = entry.shown.event {
                HomeEventButton {
                    Text(event.line(now: entry.date)).font(.line).foregroundStyle(Palette.muted).lineLimit(2)
                        .privacySensitive()
                }
                .padding(.top, Metrics.Spacing.xs)
            }
        }
    }

    private var sentence: String {
        let shown = entry.shown
        if shown.lead == .catchUp { return "Open Life to catch up." }
        if let asOf = shown.asOf { return "Nothing was waiting at \(asOf.moment)." }
        return words ?? GlanceCopy.nothingWaitingOnYou
    }
}

/// The minutes to an event, counting down by themselves. iOS picks the longest wording that fits, so the size and the
/// width are chosen for "14 min", and his text size leaves it alone.
private struct HomeMinutes: View {
    let event: HomeGlance.Event
    let now: Date
    let step: TypeStep
    let width: CGFloat

    var body: some View {
        // It rounds down: 59 seconds more, and "1 min" stays until it starts.
        Text(
            .currentDate,
            format: .timer(
                countingDownIn: now..<max(now, event.startsAt).addingTimeInterval(59), showsHours: false,
                maxFieldCount: 1, maxPrecision: .seconds(60))
        )
        .textVariant(.sizeDependent)
        .font(step)
        .dynamicTypeSize(.large)
        .lineHeight(.multiple(factor: Metrics.HomeWidget.minutesLine))
        .frame(maxWidth: width, alignment: .leading)
    }
}

/// An event's title, then its start and place.
private struct HomeEventWords: View {
    let event: HomeGlance.Event
    let asOf: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.tight) {
            Text(event.title).font(.threadStrong)
            Text(HomeWords.at(event)).font(.line).foregroundStyle(Palette.muted)
            HomeAge(asOf: asOf)
        }
        .privacySensitive()
    }
}

/// His calendar, on that event's day.
private struct HomeEventButton<Label: View>: View {
    @ViewBuilder let label: Label

    var body: some View {
        Button(intent: OpenNextEventIntent(isForDirections: false)) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) { label }
                .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

private struct HomeDirections: View {
    let isWide: Bool

    var body: some View {
        Button(intent: OpenNextEventIntent(isForDirections: true)) {
            HomePill(title: "Directions", isMain: true, isWide: isWide)
        }
        .buttonStyle(.plain)
    }
}

/// Opens the card, where he sends or answers; and the app's own Later.
private struct HomeCardButtons: View {
    let card: HomeGlance.Card
    let entry: HomeEntry
    let isWide: Bool

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            HomeOpens(url: card.link) {
                HomePill(title: card.hasDraft ? "Open draft" : GlanceCopy.open, isMain: true, isWide: isWide)
            }
            // Before iOS 27 the tap would run in the widget, which can't put a card off.
            if #available(iOS 27.0, *), card.canWait, entry.shown.asOf == nil, let glance = entry.glance {
                Button(intent: HomeLaterIntent(ref: card.ref, of: glance)) {
                    HomePill(title: UICopy.later, isMain: false, isWide: false)
                }
                .buttonStyle(.plain)
            }
        }
    }
}

private struct HomePill: View {
    @Environment(\.widgetRenderingMode) private var mode
    let title: String
    let isMain: Bool
    let isWide: Bool

    var body: some View {
        // Painted in one tint, dark words on a cream pill would vanish.
        let isFilled = isMain && mode != .accented
        Text(title).font(.lineStrong).foregroundStyle(isFilled ? Palette.on : Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: isWide ? .infinity : nil, minHeight: Metrics.HomeWidget.pill)
            .pillFill(isFilled ? Palette.fg : Palette.tint)
    }
}

/// "Ask Life" and its microphone, which alone starts listening.
private struct HomeAsk: View {
    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            HomeOpens(url: HomeLink.thread) {
                Text(GlanceCopy.askLife).font(.body15).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading).contentShape(.rect)
            }
            Button(intent: TalkToLifeIntent()) {
                Glyph(.mic, size: Metrics.HomeWidget.micGlyph)
                    .foregroundStyle(mode == .accented ? Palette.fg : Palette.on)
                    .frame(width: Metrics.HomeWidget.mic, height: Metrics.HomeWidget.mic)
                    .background(mode == .accented ? Palette.tint : Palette.fg, in: .circle)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(GlanceCopy.talkToLife)
        }
        .padding(.leading, Metrics.Spacing.l).padding(.trailing, Metrics.Spacing.compact)
        .frame(height: Metrics.tapTarget)
        .pillFill(Palette.tint)
    }
}

/// Large's rows, one line each: the next cards, then the next event, then the work under way.
private struct HomeRows: View {
    private enum Row {
        case card(HomeGlance.Card)
        case event(HomeGlance.Event)
        case work(String)
    }

    let entry: HomeEntry
    let most: Int

    private var rows: [Row] {
        let shown = entry.shown
        let event = shown.event.map { [Row.event($0)] } ?? []
        return Array((shown.cards.map(Row.card) + event + shown.work.map(Row.work)).prefix(most))
    }

    var body: some View {
        ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
            switch row {
            case .card(let card):
                HomeOpens(url: card.link) {
                    line(card.title, trailing: HomeWords.trailing(card, now: entry.date)) {
                        HomeFace(face: card.face, size: Metrics.HomeWidget.rowFace)
                    }
                }
            case .event(let event):
                HomeEventButton {
                    line(event.title, trailing: HomeWords.capitalised(event.when(now: entry.date))) {
                        HomeFace(face: .init(icon: "calendar"), size: Metrics.HomeWidget.rowFace)
                    }
                }
            case .work(let doing):
                HomeOpens(url: HomeLink.work) {
                    line(doing, trailing: "Working") {
                        HomeFace(face: .init(icon: "tools"), size: Metrics.HomeWidget.rowFace)
                    }
                }
            }
        }
    }

    private func line(_ title: String, trailing: String?, @ViewBuilder mark: () -> some View) -> some View {
        HStack(spacing: Metrics.Spacing.row) {
            mark()
            Text(title).font(.body15).frame(maxWidth: .infinity, alignment: .leading).privacySensitive()
            if let trailing { Text(trailing).font(.meta).foregroundStyle(Palette.muted).fixedSize() }
        }
        .frame(minHeight: Metrics.HomeWidget.row).contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// Who or what a card is about: a person's face with the app their message goes through, else that app, else an icon.
private struct HomeFace: View {
    @Environment(\.widgetRenderingMode) private var mode
    let face: HomeGlance.Card.Face
    let size: CGFloat
    /// The app's mark on a person's face, where it is big enough to read.
    var badge: CGFloat?

    var body: some View {
        if let name = face.name {
            Face(
                name: name, kind: face.isOrganization ? .organization : nil, pictureID: face.pictureID, size: size
            )
            .overlay(alignment: .bottomTrailing) {
                if let badge, let network = face.network {
                    // On a disc of the page's ground, as a chat's row; one tint would fill that disc.
                    NetworkMark(network: network, size: badge).padding(Metrics.Spacing.optical)
                        .background(mode == .accented ? Color.clear : Palette.bg, in: .circle)
                        .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
                }
            }
            .privacySensitive()
        } else {
            mark.frame(width: size, height: size).background(Palette.tint, in: .circle).accessibilityHidden(true)
        }
    }

    @ViewBuilder private var mark: some View {
        let side = size * Metrics.HomeWidget.markShare
        if let network = face.network {
            NetworkMark(network: network, size: side)
        } else if let icon = face.icon {
            LifeIcon(icon, size: side)
        } else {
            Glyph(.life, size: side)
        }
    }
}

private struct HomeTitle: View {
    let title: String
    let step: TypeStep
    let lines: Int

    init(_ title: String, step: TypeStep = .widgetTitle, lines: Int) {
        (self.title, self.step, self.lines) = (title, step, lines)
    }

    var body: some View {
        Text(title).font(step).lineHeight(.multiple(factor: Metrics.HomeWidget.titleLine)).lineLimit(lines)
            .privacySensitive()
    }
}

/// The draft's first words, quoted as everywhere else; nothing at no lines, or without a draft.
private struct HomeDraft: View {
    let words: String?
    let lines: Int

    var body: some View {
        if let words, lines > 0 {
            Text(words).font(.line).lineLimit(lines).padding(.leading, Metrics.Spacing.row)
                .overlay(alignment: .leading) { Palette.tint.frame(width: Metrics.Stroke.quoteBar) }
                .privacySensitive()
        }
    }
}

/// When the lead was read, once that is too long ago to go unsaid.
private struct HomeAge: View {
    let asOf: Date?

    var body: some View {
        if let age = HomeWords.age(asOf) {
            Text(age).font(.line).foregroundStyle(Palette.muted)
        }
    }
}

/// A part of the widget with a page of its own; without one the tap is the widget's.
private struct HomeOpens<Label: View>: View {
    let url: URL?
    @ViewBuilder let label: Label

    var body: some View {
        if let url { Link(destination: url) { label } } else { label }
    }
}

private enum HomeWords {
    static func age(_ asOf: Date?) -> String? { asOf.map { "As of \($0.moment)" } }

    static func waiting(_ count: Int) -> String { "\(count) waiting" }

    /// "At 14:20, 12 Example Street"
    static func at(_ event: HomeGlance.Event) -> String {
        ["At \(event.time())", event.place].compactMap(\.self).joined(separator: ", ")
    }

    /// The day a card is due, else that its draft is there.
    static func trailing(_ card: HomeGlance.Card, now: Date) -> String? {
        card.deadline.map { capitalised(DeadlineWords.day($0, now: now)) }
            ?? (card.hasDraft ? GlanceCopy.draftReady : nil)
    }

    static func capitalised(_ words: String) -> String { words.prefix(1).uppercased() + words.dropFirst() }

    /// What VoiceOver reads for the whole of small.
    static func sentence(_ parts: String?...) -> String { parts.compactMap(\.self).joined(separator: ". ") }
}

#if DEBUG
    /// Made-up cards, in the design's three states.
    nonisolated extension HomeEntry {
        private static func sample(cards: [HomeGlance.Card], event: HomeGlance.Event?, work: [String] = []) -> Self {
            var glance = HomeGlance(for: PairingTarget(origin: URL(filePath: "/")))
            glance.cards = .init(readAt: .now, cards: cards)
            glance.nextEvent = .init(readAt: .now, event: event)
            glance.work = .init(readAt: .now, doing: work)
            return Self(date: .now, glance: glance)
        }

        fileprivate static var reply: Self {
            sample(
                cards: [
                    .init(
                        ref: "dec_1", title: "Saturday with Mai?", face: .init(name: "Mai", network: "whatsapp"),
                        link: nil, hasDraft: true, draft: "Yes! 7 at the usual place?", canWait: true),
                    .init(
                        ref: "dec_2", title: "Phone bill, €32", face: .init(icon: "receipt"), link: nil, deadline: .now),
                    .init(ref: "dec_3", title: "Send Leo the trip photos", face: .init(name: "Leo"), link: nil),
                ], event: nil)
        }

        fileprivate static var leave: Self {
            sample(
                cards: reply.glance?.cards?.first ?? [],
                event: .init(
                    title: "Dentist", startsAt: .now.addingTimeInterval(14 * 60), location: "12 Example Street"))
        }

        fileprivate static var calm: Self {
            sample(
                cards: [],
                event: .init(title: "Dinner with Noa", startsAt: .now.addingTimeInterval(3 * 3600), location: nil),
                work: ["Life is booking the plumber"])
        }

        fileprivate static var old: Self {
            Self(date: .now.addingTimeInterval(90 * 60), glance: reply.glance)
        }

        fileprivate static var unread: Self { Self(date: .now, glance: nil) }
    }

    #Preview("Small", as: .systemSmall) {
        HomeWidget()
    } timeline: {
        HomeEntry.reply
        HomeEntry.leave
        HomeEntry.calm
        HomeEntry.old
        HomeEntry.unread
    }

    #Preview("Medium", as: .systemMedium) {
        HomeWidget()
    } timeline: {
        HomeEntry.reply
        HomeEntry.leave
        HomeEntry.calm
        HomeEntry.old
        HomeEntry.unread
    }

    #Preview("Large", as: .systemLarge) {
        HomeWidget()
    } timeline: {
        HomeEntry.reply
        HomeEntry.leave
        HomeEntry.calm
        HomeEntry.old
        HomeEntry.unread
    }
#endif
