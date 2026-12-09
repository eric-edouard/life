import LifeConnector
import LifeUI
import SwiftUI
import UIKit

// The thread's components (docs/design/2026-11-23-chat-first/2026-11-25-app-v4-design-system.md): what the screens are built
// from. Pure views over plain values, no store: the catalog shows each in every state, and a screen only assembles.

/// A mark on a message: the rating's three marks, and 👀 for work handed on. Monotone in Life's interface (owner,
/// 26 Nov 2026). A reaction is never his OK and never `said`.
enum Reaction: String, CaseIterable {
    case handedOn = "👀"
    case down = "👎"
    case up = "👍"
    case delighted = "🤩"

    /// The three he gives: the rating's and a reaction's.
    static let rating: [Reaction] = [.down, .up, .delighted]
}

extension RatingMark {
    /// The wire's mark for each of the rating's three: 👎 is bad, 👍 is okay, 🤩 is good (delighted). The one mapping.
    static func of(_ reaction: Reaction) -> RatingMark {
        switch reaction {
        case .down: .bad
        case .up: .okay
        case .delighted: .good
        case .handedOn: .unknown
        }
    }
}

struct ReactionMark: View {
    let reaction: Reaction

    var body: some View {
        // The system font: an emoji in Manrope's line box measures as clipped.
        Text(reaction.rawValue).font(.callout).accessibilityHidden(true)
    }
}

/// Life's thinking mark: three dots that rise in turn (still under Reduce Motion).
struct ThinkingMark: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric private var dot = 4.0

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: dot * 0.8) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().fill(Palette.muted).frame(width: dot, height: dot)
                        .opacity(reduceMotion ? 0.7 : 0.35 + 0.65 * max(0, sin(t * 4 - Double(i) * 0.9)))
                }
            }
        }
        .accessibilityHidden(true)
    }
}

extension View {
    /// An accessibility id for the end-to-end tests, when there is one. Never on a container: it overrides its children's.
    @ViewBuilder func identified(_ id: String?) -> some View {
        if let id { accessibilityIdentifier(id) } else { self }
    }
}

/// His question heads its turn, in a trailing bubble in the threaded layout. `waiting` goes when he is back, `failed` is
/// tapped to ask again; Life's mark sits on the bubble's top corner, as a message reaction does, and pops in.
struct ThreadTurnQuestion: View {
    enum State { case sent, waiting, failed }
    let words: String
    /// The photos and files that went with his words, over them.
    var files: [ThreadFile] = []
    var state = State.sent
    var reaction: Reaction?
    /// A failed question is tapped to ask again.
    var retry: () -> Void = {}
    @ScaledMetric private var mark = Metrics.reactionMark
    @Environment(\.designCatalog) private var catalog
    @Environment(\.colorScheme) private var scheme
    @Environment(\.fillAsk) private var fillAsk

    private var hasBackground: Bool { catalog.value("owner.background") != "none" }
    private var background: Color {
        let value = catalog.value("owner.background")
        let colors: [String: Color] = [
            "none": .clear, "tint": Palette.tint, "bg": Palette.bg, "fg": Palette.fg,
            "card": Palette.card, "tile": Palette.tile, "sheet": Palette.sheet, "paper": Palette.paper,
            "muted": Palette.muted, "faint": Palette.faint, "line": Palette.line, "flag": Palette.flag,
            "ai": Palette.ai, "ok": Palette.ok, "on": Palette.on,
        ]
        if let color = colors[value] { return color }
        let pair = value.split(separator: "/")
        guard pair.count == 2, let light = UInt32(pair[0].dropFirst(), radix: 16),
            let dark = UInt32(pair[1].dropFirst(), radix: 16)
        else { return Palette.card }
        return Palette.token(dark: dark, light: light)
    }

    // Pick black or white by WCAG relative luminance, independently in both appearances.
    private var foreground: Color {
        let value = catalog.value("owner.background")
        guard hasBackground, value != "tint" else { return Palette.fg }
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
        UIColor(background).resolvedColor(with: traits).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        func linear(_ v: CGFloat) -> CGFloat { v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
        let luminance = 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
        return luminance > 0.179 ? Palette.onLightBubble : Palette.onDarkBubble
    }

    private var question: some View {
        Text(words).font(.ownerMessage).foregroundStyle(foreground)
            .padding(.horizontal, hasBackground ? catalog.number("owner.horizontalPadding") : 0)
            .padding(.vertical, hasBackground ? catalog.number("owner.verticalPadding") : 0)
            .background(background, in: .rect(cornerRadius: Metrics.Radius.block))
            // A long press lifts the bubble with the system's menu.
            .contentShape(.contextMenuPreview, .rect(cornerRadius: Metrics.Radius.block))
            .contextMenu {
                Button("Copy") { UIPasteboard.general.string = words }
                if let fillAsk {
                    Button("Edit and ask again") { fillAsk(words) }
                }
            }
    }

    /// His files, then his words: one question, which a failed one's tap asks again and Life's reaction marks.
    private var asked: some View {
        VStack(alignment: .trailing, spacing: catalog.number("owner.statusGap")) {
            if !files.isEmpty { SentFiles(files: files) }
            if !words.isEmpty { question }
        }
        // Only a failed question is a button: a disabled one would dim his words.
        .onTapGesture { if state == .failed { retry() } }
        .accessibilityAddTraits(state == .failed ? .isButton : [])
        .accessibilityHint(state == .failed ? "Not sent. Tap to try again" : "")
        .overlay(alignment: .topLeading) {
            if let reaction {
                ReactionMark(reaction: reaction).frame(width: mark, height: mark)
                    .padding(Metrics.Spacing.xs)
                    .background(Palette.card, in: .circle)
                    .overlay(Circle().stroke(Palette.bg, lineWidth: Metrics.Spacing.xs / 2))
                    .offset(x: -mark / 2, y: -mark / 2)
                    .transition(.scale(scale: 0.2, anchor: .bottomTrailing).combined(with: .opacity))
            }
        }
        .motion(Motion.react, value: reaction)
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: catalog.number("owner.statusGap")) {
            asked
            if state == .waiting {
                // As the prototype's `.q`: a clock and when it goes.
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.clock, size: 13)
                    Text("when you're back")
                }
                .font(.threadCaption).foregroundStyle(Palette.muted)
            }
        }
        .padding(.leading, catalog.number("owner.inset"))
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// A version he redrafted past: a faded row above the one that replaced it, its face, its words and why (v3's `.a-old`).
struct EarlierDraftRow: View {
    let words: String
    var why = String(localized: "Earlier draft")
    var face: ItemFace?
    var icon = Glyph.Mark.bubble

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            ItemDisc(face: face, icon: icon)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(words).font(.bodyStrong)
                Text(why).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading).opacity(Metrics.Opacity.earlier)
        .accessibilityElement(children: .combine)
    }
}

/// A long task's mark: a still ring in `muted` that fills at each milestone (docs/brand.md). It never turns, so it never
/// reads as a spinner (owner, 26 Nov 2026).
struct StillRing: View {
    /// 0 to 1.
    let progress: Double
    @ScaledMetric private var size = Metrics.pieSmall

    init(progress: Double, size: CGFloat = Metrics.pieSmall) {
        self.progress = progress
        _size = ScaledMetric(wrappedValue: size)
    }

    var body: some View {
        ZStack {
            Circle().stroke(Palette.muted.opacity(0.28), lineWidth: size * 0.16)
            Circle().trim(from: 0, to: max(progress, 0.06)).stroke(
                Palette.muted, style: StrokeStyle(lineWidth: size * 0.16, lineCap: .round)
            )
            .rotationEffect(.degrees(-90))
        }
        .padding(size * 0.08).frame(width: size, height: size).accessibilityLabel(UICopy.underWay).accessibilityValue(
            Text(progress, format: .percent.precision(.fractionLength(0))))
    }
}

/// Where an item of the thread stands, as its row draws it.
enum ItemState: Hashable {
    case needsYou, later, waitingOnSomeone, settled, outdated, queued, stopped
    /// Life is looking for the step done (his "I paid it"): a spinner and its line, until it says.
    case looking
    /// Handed off: the pie's fill and the estimate ("About 20 min", then "About 10 min left").
    case underWay(progress: Double, estimate: String?)
    /// A send he undid: the outcome, in his words' place ("Deleted for both of you").
    case undone(String)

    /// Which state it is, whatever it carries: a change of kind is what the row shows (a progress tick is not).
    var kind: String {
        switch self {
        case .underWay: "underWay"
        case .undone: "undone"
        default: "\(self)"
        }
    }
}

/// Whose face an item has: a person's picture or initial (who asks), else a mark (a thing with no one behind it).
enum ItemFace: Equatable {
    case party(Party)
    case initial(String)
    /// A network's own mark (`NetworkMark`): a fix of a network that signed Life out.
    case network(String)
    /// An SF Symbol (onboarding's rows).
    case symbol(String)
    /// An icon Life names by key (`LifeIcon`): the ask's own, else its matter's.
    case icon(String)
    /// The matter's icon the prototype draws with its own mark (a place's pin, a bank).
    case mark(Glyph.Mark)
}

/// One item of the thread as a bare row that unfolds (v3's row): its 40 pt face, the title, a line under it that says how
/// it stands (a settled one starts with a green tick), and a chevron. A tap unfolds its card under the row, on the wash
/// with the corners of a card; alone (an ask shown on its own) the row and its card are one dark card, with no chevron.
struct ThreadItemRow<Detail: View>: View {
    let title: String
    let state: ItemState
    var icon = Glyph.Mark.doc
    /// A person's face, when someone asks; the `icon` mark otherwise.
    var face: ItemFace?
    /// What the row says under its title: "Jade · today", "Later · 9:00", why it went out of date.
    var line: String?
    var isOpen = false
    /// It has a card to unfold: the chevron. A row whose tap does something else (asks again) has none.
    var canFold = true
    var isInteractive = true
    /// Shown on its own (an ask Life brought, the one ask of an answer): open, it is one dark card.
    var isAlone = false
    let toggle: () -> Void
    @ViewBuilder var detail: Detail
    @Environment(\.dynamicTypeSize) private var typeSize
    private var isLargeText: Bool { typeSize > .large }
    private var isCard: Bool { isAlone && isOpen }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.s) {
                if isInteractive {
                    Button(action: toggle) { header }
                        .buttonStyle(.plain)
                        .accessibilityValue(
                            [
                                state == .stopped ? "Stopped" : nil,
                                canFold && !isCard ? (isOpen ? "Expanded" : "Collapsed") : nil,
                            ].compactMap { $0 }.joined(separator: ", ")
                        )
                        .accessibilityHint(canFold && !isCard ? (isOpen ? "Folds" : "Unfolds") : "")
                } else {
                    header
                }
            }
            if isOpen {
                if isCard {
                    detail
                } else {
                    // The card unfolds under the row, on the wash (the prototype's `.a-unf .s-card`).
                    detail.padding(Metrics.Spacing.m + 2).frame(maxWidth: .infinity, alignment: .leading)
                        .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.sheet))
                }
            }
        }
        .opacity(state == .outdated ? Metrics.Opacity.faded : 1)
        // 10 pt above and below a row, so a two-line title has room; alone and open, one dark card (v3's `.s-card`).
        .padding(isCard ? Metrics.Spacing.m + 2 : 0).padding(.vertical, isCard ? 0 : 10)
        .background(isCard ? Palette.card : .clear, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .motion(Motion.standard, value: state.kind).motion(Motion.standard, value: line)
        .washes(on: state.kind)
    }

    private var header: some View {
        HStack(spacing: Metrics.Spacing.m) {
            ItemDisc(face: face, icon: icon, isExpanded: isOpen)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                // Two lines at most on the row, ending "…" (the prototype's `rows2`); whole once open.
                // Past the default text sizes both wrap whole, so no words are cut.
                Text(title).font(isOpen ? .header : .rowTitle).multilineTextAlignment(.leading)
                    .lineLimit(isOpen || isLargeText ? nil : 2)
                // The line under it stays one line, ending "…".
                lineView.lineLimit(isLargeText ? nil : 1)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if canFold, !isCard {
                Glyph(.fold, size: 18).foregroundStyle(Palette.muted).rotationEffect(
                    .degrees(isOpen ? 0 : 180))
            }
        }
        .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
    }

    @ViewBuilder private var lineView: some View {
        switch state {
        case .underWay(let progress, let estimate):
            HStack(spacing: Metrics.Spacing.s) {
                StillRing(progress: progress, size: Metrics.pieSmall)
                Text(estimate ?? UICopy.underWay).font(.line).foregroundStyle(Palette.muted)
            }
        case .undone(let outcome):
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                Text(outcome).font(.line).foregroundStyle(Palette.muted)
            }
        case .queued:
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.clock, size: 13).accessibilityHidden(true)
                Text(line ?? UICopy.queued)
            }.font(.line).foregroundStyle(Palette.muted)
        case .stopped: Text("Stopped").font(.line).foregroundStyle(Palette.muted)
        case .looking:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                Text(line ?? "Looking…").font(.line).foregroundStyle(Palette.muted)
            }
        case .settled:
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.tick, size: 13).foregroundStyle(Palette.ok)
                    .accessibilityLabel(UICopy.settled)
                if let line { Text(line).font(.line).foregroundStyle(Palette.muted) }
            }
        default: if let line { Self.coral(line).font(.line).foregroundStyle(Palette.muted).contentTransition(.opacity) }
        }
    }

    /// "Jade · today": the day is coral when it is today or tonight (owner, 26 Nov 2026).
    private static func coral(_ line: String) -> Text {
        line.components(separatedBy: " · ").enumerated().reduce(Text(verbatim: "")) { all, part in
            let (i, word) = part
            let piece = ["today", "tonight"].contains(word) ? Text(word).foregroundStyle(Palette.flag) : Text(word)
            return Text("\(all)\(i > 0 ? Text(" · ") : Text(verbatim: ""))\(piece)")
        }
    }
}

/// An item's round face, 40 pt (v3's `.disc`): who asks, else a mark. It grows with the text size. Bare (a chat row's
/// lead, `ChatLinkRow`): the mark alone at `bare` points in the words' colour, no disc behind it.
struct ItemDisc: View {
    let face: ItemFace?
    var icon = Glyph.Mark.doc
    var isExpanded = false
    var bare: CGFloat?
    @ScaledMetric private var disc = Metrics.disc
    private var size: CGFloat { bare ?? (isExpanded ? disc * Metrics.askDisc / Metrics.disc : disc) }
    private var ink: Color { bare == nil ? Palette.muted : Palette.fg }

    var body: some View {
        Group {
            switch face {
            case .party(let party): Face(party: party, size: size)
            case .initial(let letter): Text(letter.uppercased()).font(.rowTitle).foregroundStyle(Palette.muted)
            case .network(let network): NetworkMark(network: network, size: bare ?? 22)
            // A filled symbol weighs more than the stroked marks: bare, it is drawn lighter and a little smaller.
            case .symbol(let name):
                Image(systemName: name).font(
                    .system(size: bare.map { $0 - 2 } ?? 17, weight: bare == nil ? .regular : .light)
                )
                .foregroundStyle(ink)
            case .icon(let key): LifeIcon(key, size: bare ?? 20).foregroundStyle(ink)
            case .mark(let mark): Glyph(mark, size: bare ?? 20).foregroundStyle(ink)
            case nil: Glyph(icon, size: bare ?? 20).foregroundStyle(ink)
            }
        }
        .frame(width: size, height: size).background(bare == nil ? Palette.tint : .clear, in: .circle)
        .accessibilityHidden(true)
    }
}

/// "How am I doing?": one quiet pill under a settled ask, its own row. A tap keeps the picked mark, says "Thanks" and
/// dims the row; the cross takes it away.
struct RatingRow: View {
    var question = "How am I doing?"
    /// The mark he gave: the others and the cross go, the row says "Thanks" and dims.
    var picked: Reaction?
    var pick: (Reaction) -> Void = { _ in }
    var close: () -> Void = {}
    /// A mark's id for the end-to-end tests.
    var identify: (Reaction) -> String? = { _ in nil }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                words
                Spacer(minLength: 0)
                marks
            }
            VStack(alignment: .leading, spacing: 0) {
                words.padding(.top, Metrics.Spacing.s)
                HStack(spacing: Metrics.Spacing.s) { marks }
            }
        }
        .buttonStyle(.plain).padding(.horizontal, Metrics.Spacing.l)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.tapTarget / 2))
        .opacity(picked == nil ? 1 : Metrics.Opacity.faded)
        .motion(Motion.standard, value: picked)
    }

    private var words: some View {
        Text(picked == nil ? question : "Thanks").font(.line).foregroundStyle(Palette.muted)
            .contentTransition(.opacity)
    }

    @ViewBuilder private var marks: some View {
        ForEach(Reaction.rating, id: \.self) { mark in
            Button {
                pick(mark)
            } label: {
                ReactionMark(reaction: mark).fixedSize()
                    .frame(minWidth: Metrics.ratingMark, minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            // Read as its word, never the emoji (whose glyph overflows its text box: the audit's "clipped").
            .accessibilityRepresentation {
                Button {
                    pick(mark)
                } label: {
                    Image(systemName: "star")
                }
                .accessibilityLabel(
                    ["bad": "Not good", "okay": "Good", "good": "Great"][RatingMark.of(mark).rawValue] ?? "Rate")
            }
            .identified(identify(mark))
            .scaleEffect(picked == mark ? 1.1 : 1).opacity(picked == nil || picked == mark ? 1 : 0)
            .disabled(picked != nil)
        }
        if picked == nil {
            Button(action: close) {
                Glyph(.close, size: 14).foregroundStyle(Palette.faint).frame(
                    width: Metrics.ratingMark, height: Metrics.tapTarget)
            }
            .accessibilityLabel("Close")
        }
    }
}

/// What the one out-of-reach mark says, the same `NoticeBlock` in the thread (`Notices`) and on every Messaging screen:
/// the title and mark by why Life can't be reached, with since when beside the title (so the line under it stays
/// short at any text size), and Messaging's own words, where nothing waits to go (P6).
struct OutOfReachNotice: Equatable {
    let title: String
    let mark: Glyph.Mark
    /// Under the title in Messaging; the thread says what waits instead (`Notices`).
    let messagingWords: String

    static func of(isOffline: Bool) -> OutOfReachNotice {
        isOffline
            ? OutOfReachNotice(
                title: "You’re offline", mark: .offline, messagingWords: "Nothing is sent until you’re online")
            : OutOfReachNotice(
                title: "Your computer isn't answering", mark: .mac,
                messagingWords: "Marks wait until your computer answers")
    }

    /// The thread's title, then since when, on the chat rows' clock (the phone's locale; past today, their day):
    /// "You're offline · since 5:00 PM", "… · since Mon".
    func title(since: Date?, now: Date = Date()) -> String {
        since.map { "\(title) · \(unbroken("since \(Self.time($0, now: now))"))" } ?? title
    }

    /// Messaging's line under the plain title, since when first, so the title never wraps on a dangling "·":
    /// "Since 14:05. Nothing is sent until your computer answers".
    func messagingLine(since: Date?, now: Date = Date()) -> String {
        since.map { "Since \(Self.time($0, now: now)). \(messagingWords)" } ?? messagingWords
    }

    /// The hour today, a day before (the chat rows' clock).
    private static func time(_ date: Date, now: Date) -> String {
        chatRowTimeOf(date, now: now, calendar: .autoupdatingCurrent)
    }
}

/// A notice Life starts, an ask's header only: a round icon, the title, one muted line; no tap, no answers (the design
/// "into the chat", 30 Nov 2026).
struct NoticeBlock: View {
    let title: String
    var message: String?
    /// The trouble is over: a green tick leads its line (the notice settles where it stood).
    var isSettled = false
    var mark: Glyph.Mark?
    /// The tests' handle (`AID`).
    var id: String?
    /// The disc grows with the text size, so the mark stays inside it and inside the gutter.
    @ScaledMetric private var disc = Metrics.disc

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
            Group {
                if let mark { Glyph(mark, size: 20) } else { Image(systemName: "exclamationmark.circle") }
            }
            .font(.rowTitle).foregroundStyle(Palette.muted)
            .frame(width: disc, height: disc).background(Palette.tint, in: .circle)
            // The disc centres on the title's first line, however many lines it wraps to: that line's baseline sits
            // about a sixth of the disc under its centre (both grow with the text size).
            .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + $0.height / 6 }
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg).multilineTextAlignment(.leading)
                if let message {
                    HStack(spacing: Metrics.Spacing.xs) {
                        if isSettled { Glyph(.tick, size: 13).foregroundStyle(Palette.ok) }
                        Text(message).font(.line).foregroundStyle(Palette.muted)
                    }
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .frame(minHeight: Metrics.tapTarget)
        .accessibilityElement(children: .combine)
        .identified(id)
    }
}
