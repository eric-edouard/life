import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// What Text size and spacing changes now: all text or one style, one gap, or his bubble.
struct TextPick: Equatable {
    enum Mode { case text, gaps, bubble }

    var mode = Mode.text
    /// Nil: all text.
    var style: String?
    var gap = "thread.speakerGap"

    /// The part of the sample it is about.
    var part: String? {
        switch mode {
        case .text: style
        case .gaps: gap
        case .bubble: "owner.message"
        }
    }
}

/// A made-up answer drawn with his text and spacing: a tap on words or on a gap picks it, two fingers make it larger or
/// smaller. It scrolls in its own window, fading at both ends.
struct TextSizeSample: View {
    let pick: TextPick
    let choose: (TextPick) -> Void
    /// How much larger two fingers make it, from where they started; true once they lift.
    let pinch: (Double, Bool) -> Void
    @Environment(\.designCatalog) private var catalog
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let fades: [Gradient.Stop] = [
        .init(color: .clear, location: 0), .init(color: .black, location: 0.05),
        .init(color: .black, location: 0.92), .init(color: .clear, location: 1),
    ]

    var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                answer
                    .padding(.top, Metrics.Spacing.l).padding(.bottom, Metrics.Spacing.xl)
                    .padding(.horizontal, catalog.number("thread.gutter"))
                    .overlay(alignment: .leading) {
                        if pick.mode == .gaps {
                            SampleGap(id: "thread.gutter", isWide: true, pick: pick, choose: choose)
                        }
                    }
            }
            .scrollIndicators(.hidden)
            .onChange(of: pick) { _, new in
                guard let part = new.part else { return }
                if reduceMotion {
                    reader.scrollTo(part, anchor: .center)
                } else {
                    withAnimation(Motion.standard) { reader.scrollTo(part, anchor: .center) }
                }
            }
        }
        .frame(height: Metrics.Settings.textSample)
        .mask { LinearGradient(stops: Self.fades, startPoint: .top, endPoint: .bottom) }
        .simultaneousGesture(
            MagnifyGesture()
                .onChanged { pinch($0.magnification, false) }
                .onEnded { pinch($0.magnification, true) }
        )
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Example answer")
    }

    private var answer: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            words("greeting", "Hello", .greeting)
            gap("thread.turnGap")
            bubble
            gap("thread.speakerGap")
            words("answer.heading2", "At 14:10", .threadHeading2)
            gap("answer.headingAfter")
            paragraph
            gap("answer.paragraphGap")
            words("answer.body", "The next one is an hour later.", .threadBody, isFirst: false)
            gap("answer.headingBefore")
            words("answer.heading3", "To bring", .threadHeading3)
            gap("answer.headingAfter", isFirst: false)
            item("Your ticket", isFirst: true)
            gap("answer.listItemGap")
            item("A sweater", isFirst: false)
            gap("thread.itemGap")
            words("thread.secondary", "From your mail, this morning", .threadSecondary, color: Palette.muted)
            gap("thread.itemGap", isFirst: false)
            words("answer.code", "Seat 21, coach 7", .answerCode)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The thread's own bubble, and when it was seen.
    private var bubble: some View {
        let isCentered = catalog.value(TextDesign.position) == "center"
        return VStack(alignment: isCentered ? .center : .trailing, spacing: catalog.number("owner.statusGap")) {
            Button {
                choose(TextPick(mode: .text, style: "owner.message", gap: pick.gap))
            } label: {
                // As narrow as its words while they fit, so the mark under it is about the bubble.
                ViewThatFits(in: .horizontal) {
                    ThreadTurnQuestion(words: "When is my train?").fixedSize(horizontal: true, vertical: false)
                    ThreadTurnQuestion(words: "When is my train?")
                }
                .allowsHitTesting(false).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .background {
                if pick.part == "owner.message" {
                    SampleGlow(radius: Metrics.Radius.block + Metrics.Spacing.xs).padding(-Metrics.Spacing.xs)
                        .padding(isCentered ? .horizontal : .leading, catalog.number("owner.inset"))
                }
            }
            .opacity(pick.mode == .gaps ? 0.55 : 1)
            .accessibilityLabel("When is my train?")
            .accessibilityHint("Changes your messages")
            .id("owner.message")
            words("thread.caption", "Seen 09:40", .threadCaption, color: Palette.muted)
        }
        .frame(maxWidth: .infinity, alignment: isCentered ? .center : .trailing)
    }

    /// Answer words and bold ones on one line, as an answer has them; each run is its own tap.
    private var paragraph: some View {
        let body = run("It leaves from platform 4. ", "answer.body", .threadBody)
        let bold = run("Leave home by 13:30.", "answer.strong", .threadStrong)
        return Text(body + bold)
            .lineSpacing(catalog.number("answer.body.lineSpacing"))
            .tint(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
            .opacity(opacity)
            .environment(\.openURL, OpenURLAction(handler: pickRun))
            .id("answer.body")
            .background { Color.clear.id("answer.strong") }
    }

    private func pickRun(_ url: URL) -> OpenURLAction.Result {
        choose(TextPick(mode: .text, style: url.lastPathComponent, gap: pick.gap))
        return .handled
    }

    private func run(_ words: String, _ style: String, _ step: TypeStep) -> AttributedString {
        var run = AttributedString(words)
        run.font = Font(step.resolved(catalog).uiFont(at: size))
        run.foregroundColor = Palette.fg
        run.link = URL(string: "sample:/\(style)")
        if pick.mode == .text, pick.style == style { run.backgroundColor = SampleGlow.color }
        return run
    }

    private func item(_ words: String, isFirst: Bool) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.zero) {
            Text("•").font(.threadBody).foregroundStyle(Palette.fg).opacity(opacity).accessibilityHidden(true)
            if pick.mode == .gaps {
                SampleGap(id: "answer.listMarkerGap", isWide: true, pick: pick, choose: choose)
                    .id(isFirst ? "answer.listMarkerGap" : "answer.listMarkerGap, again")
            } else {
                Spacer().frame(width: catalog.number("answer.listMarkerGap"))
            }
            self.words("answer.body", words, .threadBody, isFirst: false)
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private var opacity: Double {
        switch pick.mode {
        case .text: 1
        case .gaps: 0.55
        case .bubble: 0.3
        }
    }

    /// `isFirst`: the one the sample scrolls to when he picks this style from the menu.
    private func words(
        _ style: String, _ words: String, _ step: TypeStep, color: Color = Palette.fg, isFirst: Bool = true
    ) -> some View {
        Button {
            choose(TextPick(mode: .text, style: style, gap: pick.gap))
        } label: {
            Text(words).font(step).foregroundStyle(color)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .background {
                    if pick.mode == .text, pick.style == style { SampleGlow().padding(-Metrics.Spacing.xs) }
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .opacity(opacity)
        .accessibilityHint(TextDesign.styles.first { $0.id == style }.map { "Changes \($0.title.lowercased())" } ?? "")
        .id(isFirst ? style : "\(style), \(words)")
    }

    @ViewBuilder private func gap(_ id: String, isFirst: Bool = true) -> some View {
        if pick.mode == .gaps {
            SampleGap(id: id, pick: pick, choose: choose).id(isFirst ? id : "\(id), again")
        } else {
            Spacer().frame(height: catalog.number(id))
        }
    }
}

/// Behind the words he picked.
private struct SampleGlow: View {
    static let color = Palette.ai.opacity(0.24)

    var radius = Metrics.Spacing.s

    var body: some View { RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Self.color) }
}

/// One gap of the sample, drawn as a band as large as the space it is.
private struct SampleGap: View {
    let id: String
    var isWide = false
    let pick: TextPick
    let choose: (TextPick) -> Void
    @Environment(\.designCatalog) private var catalog
    /// A gap of nothing can still be picked again.
    private static let thinnest: CGFloat = 2

    var body: some View {
        let space = max(catalog.number(id), Self.thinnest)
        let isPicked = pick.gap == id
        Button {
            choose(TextPick(mode: .gaps, style: pick.style, gap: id))
        } label: {
            RoundedRectangle(cornerRadius: isWide ? Metrics.Spacing.zero : Metrics.Spacing.optical, style: .continuous)
                .fill(isPicked ? Palette.ai : Palette.ai.opacity(0.26))
                .frame(width: isWide ? space : nil, height: isWide ? nil : space)
                .frame(maxWidth: isWide ? nil : .infinity, maxHeight: isWide ? .infinity : nil)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(TextDesign.gaps.first { $0.id == id }?.title ?? "Space")
        .accessibilityAddTraits(isPicked ? .isSelected : [])
    }
}
