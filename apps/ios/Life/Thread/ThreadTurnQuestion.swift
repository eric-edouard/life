import Glance
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// His question heads its turn, in a trailing bubble in the threaded layout. `waiting` goes when he is back, `failed` is
/// tapped to ask again; Life's mark sits on the bubble's top corner, as a message reaction does, and pops in.
struct ThreadTurnQuestion: View {
    enum State { case sent, waiting, failed }
    let words: String
    /// What he replied to, over his words.
    var about: ThreadWireEntry.About?
    var spoken: ThreadWireEntry.Spoken?
    /// True when the ask originated from the pendant (either batch `spoken` or fast verified `wakeStart`).
    var isFromPendant = false
    /// The photos and files that went with his words, over them.
    var files: [ThreadFile] = []
    /// Where `files` load their bytes from (`.ask` keeps copies on phone; `.pluginChat` never does).
    var fileSource: SentFiles.Source = .ask
    /// Life's question these words answer, over the bubble when it stands further up.
    var answers: String?
    var state = State.sent
    var reaction: Reaction?
    /// A "Hey Life" ask with no entry yet: where it is (listening, transcribing, or why it ended), inside his own
    /// bubble under his words. Life's side shows only Life's work.
    var heyLife: HeyLifePresentation?
    /// His tap sends the live words he sees as his ask now: shown while there are live words and no entry.
    var heyLifeSend: (() -> Void)?
    /// His tap stops listening and cancels the local ask before Life has an entry for it.
    var heyLifeCancel: (() -> Void)?
    /// Per-ask stop progress or failure on an accepted "Hey Life" bubble.
    var stopState: LifeThread.StopState?
    /// His tap stops this exact accepted "Hey Life" ask while Life is working on it.
    var stop: (() -> Void)?
    /// A failed question is tapped to ask again.
    var retry: () -> Void = {}
    @ScaledMetric private var mark = Metrics.reactionMark
    @ScaledMetric private var singleLineThreshold: CGFloat = 32
    @State private var isMultiline = false
    @Environment(\.designCatalog) private var catalog
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.fillAsk) private var fillAsk

    /// Where he put his bubble (`owner.alignment`).
    private var isCentered: Bool { catalog.value("owner.alignment") == "center" }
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

    private var isLivePendant: Bool {
        heyLife?.glyph == .listening || heyLife?.glyph == .transcribing
    }

    private var isSpokenSent: Bool {
        !words.isEmpty && (spoken != nil || isFromPendant) && heyLife == nil
    }

    private var question: some View {
        Group {
            if let about {
                ReplyBubbleLayout {
                    ReplyHeader(about: about, ink: foreground)
                        .padding([.top, .horizontal], Metrics.Spacing.xs)
                        .padding(.bottom, words.isEmpty ? Metrics.Spacing.xs : Metrics.Spacing.zero)
                    if !words.isEmpty { said }
                }
            } else {
                said
            }
        }
        .card(background)
        .overlay {
            if isLivePendant {
                RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
                    .strokeBorder(Palette.ai.opacity(0.35), lineWidth: 0.5)
                    .allowsHitTesting(false)
            }
        }
        // A long press lifts the bubble with the system's menu.
        .contentShape(.contextMenuPreview, .rect(cornerRadius: Metrics.Radius.block))
        .contextMenu {
            // A live Hey Life bubble has no entry yet: its words are still coming, nothing to copy or ask again.
            if heyLife == nil {
                Button(GlanceCopy.copy) { UIPasteboard.general.string = words }
                if let fillAsk {
                    Button("Edit and ask again") { fillAsk(about?.told(words) ?? words) }
                }
            }
        }
    }

    private var said: some View {
        let threshold = singleLineThreshold
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Group {
                // His live "Hey Life" words grow as the composer's do: only newly heard words fade in.
                if heyLife?.words != nil {
                    LiveWords(words)
                } else {
                    Text(words)
                        .foregroundStyle(heyLife != nil ? foreground.opacity(0.6) : foreground)
                }
            }
            .font(.ownerMessage).foregroundStyle(foreground)
            .frame(maxWidth: heyLife != nil ? .infinity : nil, alignment: .leading)
            .onGeometryChange(for: Bool.self) {
                $0.size.height > threshold
            } action: {
                isMultiline = $0
            }
            if let heyLife {
                HeyLifeStatus(shown: heyLife, foreground: foreground, send: heyLifeSend, cancel: heyLifeCancel)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.horizontal, hasBackground ? catalog.number("owner.horizontalPadding") : Metrics.Spacing.zero)
        .padding(
            .vertical,
            hasBackground
                ? catalog.number("owner.verticalPadding")
                    + (isMultiline ? Metrics.Spacing.optical : Metrics.Spacing.zero)
                : Metrics.Spacing.zero
        )
    }

    /// His files, then his words: one question, which a failed one's tap asks again and Life's reaction marks.
    private var asked: some View {
        VStack(alignment: .trailing, spacing: catalog.number("owner.statusGap")) {
            if !files.isEmpty { SentFiles(files: files, source: fileSource) }
            if !words.isEmpty || about != nil { question }
        }
        // Only a failed question is a button: a disabled one would dim his words.
        .onTapGesture {
            guard state == .failed else { return }
            if spoken != nil { fillAsk?(words) } else { retry() }
        }
        .accessibilityAddTraits(state == .failed ? .isButton : [])
        .accessibilityHint(state == .failed ? retryHint : "")
        .overlay(alignment: .topLeading) {
            if let reaction {
                ReactionMark(reaction: reaction).frame(width: mark, height: mark)
                    .padding(Metrics.Spacing.xs)
                    .background(Palette.card, in: .circle)
                    .overlay(Circle().stroke(Palette.bg, lineWidth: Metrics.Spacing.optical))
                    .offset(x: -mark / 2, y: -mark / 2)
                    .transition(.scale(scale: 0.2, anchor: .bottomTrailing).combined(with: .opacity))
            }
        }
        .motion(Motion.react, value: reaction)
    }

    private var retryHint: String {
        spoken == nil ? "Not sent. Tap to try again" : "Tap to review the recording before asking again"
    }

    var body: some View {
        VStack(alignment: .trailing, spacing: catalog.number("owner.statusGap")) {
            if let answers {
                Text(answers).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit(2)
                    .padding(.leading, Metrics.Spacing.m)
                    .overlay(alignment: .leading) { Palette.line.frame(width: Metrics.Stroke.quoteBar) }
            }
            asked
            if isSpokenSent {
                spokenFoot
            }
            if state == .waiting {
                // As the prototype's `.q`: a clock and when it goes.
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.clock, size: 13)
                    Text("Waiting for a connection")
                }
                .font(.threadCaption).foregroundStyle(Palette.muted)
            }
        }
        .padding(isCentered ? .horizontal : .leading, catalog.number("owner.inset"))
        .frame(maxWidth: .infinity, alignment: isCentered ? .center : .trailing)
    }

    @ViewBuilder private var spokenFoot: some View {
        let showsStop = stop != nil || stopState != nil
        let caption = HStack(spacing: Metrics.Spacing.xs) {
            Glyph(.wave, size: 12)
            Text("From the pendant").italic()
        }
        .font(.meta)
        .foregroundStyle(Palette.muted)

        VStack(alignment: isCentered ? .center : .trailing, spacing: Metrics.Spacing.xs) {
            if showsStop {
                let layout: AnyLayout =
                    dynamicTypeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: isCentered ? .center : .trailing, spacing: Metrics.Spacing.xs))
                    : AnyLayout(HStackLayout(alignment: .center, spacing: Metrics.Spacing.s))
                layout {
                    caption
                    if stopState == .stopping {
                        QuietChip("Stopping…", isBusy: true) {}
                            .accessibilityLabel("Stopping")
                    } else if let stop {
                        QuietChip(GlanceCopy.stop, action: stop)
                            .accessibilityHint("Stops this voice request")
                    }
                }
                if case .failed(let why) = stopState {
                    Text(why)
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(isCentered ? .center : .trailing)
                }
            } else {
                caption
            }
        }
    }
}

/// Where his "Hey Life" ask is, inside his bubble under his left-aligned words: right-aligned pulsing pendant dot +
/// subtle status label + compact circular icon controls (`×` cancel, `↑` send now).
private struct HeyLifeStatus: View {
    let shown: HeyLifePresentation
    let foreground: Color
    var send: (() -> Void)?
    var cancel: (() -> Void)?

    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private static let controlSize: CGFloat = 26

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                indicator
                Text(shown.title)
                    .font(.meta)
                    .foregroundStyle(foreground.opacity(0.6))
                    .contentTransition(.opacity)
            }
            if let action = shown.action {
                ActionPill(title: action.label, isFilled: false) { openURL(shown.link) }
                    .transition(.opacity)
            } else if send != nil || cancel != nil {
                HStack(spacing: Metrics.Spacing.xs) {
                    if let cancel {
                        Button(action: cancel) {
                            Glyph(.close, size: 12)
                                .foregroundStyle(foreground.opacity(0.75))
                                .frame(width: Self.controlSize, height: Self.controlSize)
                                .background(Circle().fill(foreground.opacity(0.1)))
                                .contentShape(.circle)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Cancel")
                        .accessibilityHint("Stops listening and cancels this request")
                    }
                    if let send {
                        Button(action: send) {
                            Glyph(.send, size: 13)
                                .foregroundStyle(Palette.on)
                                .frame(width: Self.controlSize, height: Self.controlSize)
                                .background(Circle().fill(foreground))
                                .contentShape(.circle)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Send")
                        .accessibilityHint("Sends these words to Life now")
                        .transition(.opacity)
                    }
                }
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? Motion.yields : Motion.morph, value: shown)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var indicator: some View {
        switch shown.glyph {
        case .listening:
            StateDot(color: Palette.ai, isLit: true)
        case .transcribing, .answering:
            Spinner(size: .small)
                .foregroundStyle(foreground.opacity(0.6))
        case .answered, .ended:
            HeyLifeMark(shown, size: 13)
        }
    }
}
