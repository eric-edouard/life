import AppKit
import CoreImage.CIFilterBuiltins
import LifeAppWire
import SwiftUI

/// One step's page (the design's `.page`): padding 8/56/28, a scrolling body whose parts rise in one after another, and the
/// foot he answers at.
struct SetupPage<Parts: View>: View {
    let setup: Setup
    /// The one cream answer, when the step has one to give.
    let answer: String?
    /// Off while the answer can't be given yet (a name still being checked): drawn muted, not tappable.
    var isAnswerOn = true
    let act: () -> Void
    @ViewBuilder let parts: Parts

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) { parts }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 12)
            }
            .scrollIndicators(.hidden)
            SetupFoot(setup: setup, answer: answer, isAnswerOn: isAnswerOn, act: act)
        }
        .padding(.top, 8)
        .padding(.horizontal, 56)
        .padding(.bottom, 28)
    }
}

/// One part of a screen: it rises in a little after the part before it (the design's `.body>*`, 0.05 s apart), and not at
/// all under Reduce Motion.
struct Part<Content: View>: View {
    /// Its place in the screen, which sets how long after the first it rises.
    let at: Int
    @ViewBuilder let content: Content
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var shown = false

    var body: some View {
        content
            .opacity(shown ? 1 : 0)
            .offset(y: shown ? 0 : 6)
            .onAppear {
                guard !shown else { return }
                guard !still else {
                    shown = true
                    return
                }
                withAnimation(.easeOut(duration: 0.35).delay(Double(at) * 0.05)) { shown = true }
            }
    }
}

/// The page's foot (the design's `.foot`): Back, one dot per live step with the current one longer, and the one cream
/// answer.
struct SetupFoot: View {
    let setup: Setup
    let answer: String?
    var isAnswerOn = true
    let act: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            if setup.canGoBack { back }
            HStack(spacing: 6) {
                ForEach(setup.live, id: \.self) { step in
                    Capsule()
                        .fill(step == setup.step ? Brand.fg : Brand.tint)
                        .frame(width: step == setup.step ? 18 : 6, height: 6)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(.easeOut(duration: 0.3), value: setup.step)
            if let answer {
                Button(answer, action: act).buttonStyle(CreamButton()).disabled(!isAnswerOn)
            }
        }
        .padding(.top, 12)
    }

    /// A step back: a circle of cream at a tenth, its chevron alone.
    private var back: some View {
        Button {
            setup.back()
        } label: {
            Image(systemName: "chevron.left")
                .font(.system(size: 15, weight: .semibold))
                .frame(width: 44, height: 44)
                .background(Brand.tint, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back")
    }
}

/// The one cream answer (the design's `.go`): a 44 pt capsule in the ink colour, its words in the surface's own.
struct CreamButton: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Cream(label: configuration.label, isPressed: configuration.isPressed)
    }

    /// The answer itself; disabled, the tint and muted words (the design's `.go:disabled`).
    private struct Cream<Label: View>: View {
        let label: Label
        let isPressed: Bool
        @Environment(\.isEnabled) private var isEnabled

        var body: some View {
            label
                .font(Brand.sans(15, 650))
                .foregroundStyle(isEnabled ? Brand.on : Brand.muted)
                .padding(.horizontal, 24)
                .frame(minWidth: 150, minHeight: 44)
                .background(isEnabled ? Brand.fg : Brand.tint, in: Capsule())
                .opacity(isPressed ? 0.82 : 1)
                .animation(.easeOut(duration: 0.25), value: isEnabled)
        }
    }
}

/// Life's mark (the design's `.mark`): its L, cream, on the brand's own 36 pt square.
struct Mark: View {
    var body: some View {
        Image(nsImage: Brand.lifeL)
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: 22, height: 22)
            .foregroundStyle(Brand.fg)
            .frame(width: 36, height: 36)
            .background(Brand.Light.fg, in: RoundedRectangle(cornerRadius: 9))
    }
}

/// A step's question (the design's `h2.q`): 26, 650, its tracking pulled in.
struct Question: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View { Text(words).font(Brand.sans(26, 650)).tracking(-0.4).padding(.top, 6) }
}

/// A step's line under its question (the design's `.lead`), never wider than a sentence reads well.
struct Lead: View {
    let words: String
    init(_ words: String) { self.words = words }
    var body: some View {
        Text(words)
            .font(Brand.sans(15))
            .foregroundStyle(Brand.muted)
            .lineSpacing(3)
            .frame(maxWidth: 560, alignment: .leading)
            .padding(.top, -6)
    }
}

/// A block in a screen (the design's `.tile`): the tile colour, 18, its lines 10 apart.
struct Tile<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 14)
            .padding(.horizontal, 16)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}

/// One line of a block (the design's `.kv`): what it is, muted, and its value, 600, at the right.
struct LabeledValue<Label: View>: View {
    let value: String
    @ViewBuilder let label: Label

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            label.font(Brand.sans(14.5)).foregroundStyle(Brand.muted)
            Spacer(minLength: 12)
            Text(value).font(Brand.sans(14.5, 600)).multilineTextAlignment(.trailing)
        }
    }
}

/// A sentence in a screen (the design's `.say`): what this Mac does, in Life's own voice.
struct Sentence: View {
    let text: Text
    init(_ words: String) { text = Text(words) }
    init(_ text: Text) { self.text = text }

    var body: some View {
        text.font(Brand.sans(15)).lineSpacing(3).frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A labelled field (the design's `.field`): its name above, muted, and a 46 pt field on the tile colour.
struct Field: View {
    let label: String
    @Binding var text: String
    var secure = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(Brand.sans(13, 600)).foregroundStyle(Brand.muted)
            Group {
                if secure {
                    SecureField("", text: $text)
                } else {
                    TextField("", text: $text)
                }
            }
            .textFieldStyle(.plain)
            .font(Brand.sans(16))
            .padding(.horizontal, 14)
            .frame(height: 46)
            .background(Brand.tile, in: RoundedRectangle(cornerRadius: Brand.control))
        }
    }
}

/// A privacy line (the design's `.priv`): the lock, then the one sentence about what leaves this Mac, or never does.
struct PrivacyLine: View {
    let words: String
    /// The lock, or what the line is about (an eye for what anyone sees).
    var symbol = "lock.fill"
    init(_ words: String, symbol: String = "lock.fill") {
        self.words = words
        self.symbol = symbol
    }

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            Image(systemName: symbol).font(.system(size: 10)).padding(.top, 2)
            Text(words).font(Brand.sans(12.5)).lineSpacing(2)
        }
        .foregroundStyle(Brand.muted)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A small action (the design's `.chip`): one step taken back, or the fix a failure offers.
struct Chip: View {
    let words: String
    var small = false
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(words)
                .font(Brand.sans(small ? 12.5 : 13.5, 600))
                .foregroundStyle(Brand.fg)
                .padding(.horizontal, small ? 12 : 14)
                .frame(height: small ? 28 : 34)
                .background(Brand.tint, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// A ring with a quarter open, turning: the design's spinner, which `ProgressView` is not.
struct Spinner: View {
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.75)
            .stroke(style: StrokeStyle(lineWidth: 1.8, lineCap: .round))
            .frame(width: 14, height: 14)
            .rotationEffect(.degrees(turning ? 360 : 0))
            .animation(.linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
            .onAppear { turning = true }
    }
}

/// An answer as a card (the design's `.opt`): a radio, its name, Life's pick in blue, one line of facts, its price.
struct OptionCard: View {
    let title: String
    var small: String?
    var fig: String?
    var figSmall: String?
    /// Whether Life's own pick is marked on it.
    var pick = false
    let chosen: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            HStack(alignment: .top, spacing: 14) {
                Circle()
                    .fill(chosen ? Brand.fg : Brand.tint)
                    .frame(width: 20, height: 20)
                    .overlay {
                        if chosen { Circle().fill(Brand.on).frame(width: 8, height: 8) }
                    }
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(title).font(Brand.sans(16, 650))
                        if pick { Text("Life's pick").font(Brand.sans(12, 650)).foregroundStyle(Brand.ai) }
                    }
                    if let small {
                        Text(small).font(Brand.sans(13.5)).foregroundStyle(Brand.muted).lineSpacing(2)
                    }
                }
                Spacer(minLength: 0)
                if let fig {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text(fig).font(Brand.sans(14, 650))
                        if let figSmall { Text(figSmall).font(Brand.sans(13.5)) }
                    }
                }
            }
            .padding(.vertical, 14)
            .padding(.horizontal, 16)
            .background {
                ZStack {
                    RoundedRectangle(cornerRadius: Brand.block).fill(Brand.tile)
                    if chosen { RoundedRectangle(cornerRadius: Brand.block).fill(Brand.fg.opacity(0.09)) }
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .multilineTextAlignment(.leading)
    }
}

/// A language as a pill (the design's `.val`): pressed when it is one of his.
struct LanguagePill: View {
    let language: String
    let on: Bool
    let act: () -> Void

    var body: some View {
        Button(action: act) {
            Text(language)
                .font(Brand.sans(14.5, 600))
                .foregroundStyle(on ? Brand.on : Brand.fg)
                .padding(.horizontal, 16)
                .frame(height: 38)
                .background(on ? Brand.fg : Brand.tint, in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// A group's heading (the design's `h3.grp`): what it gathers, with a word on why in the same quiet type.
struct GroupHeading: View {
    let words: String
    var note: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(words).font(Brand.sans(13, 650))
            if let note { Text(note).font(Brand.sans(13)) }
        }
        .foregroundStyle(Brand.muted)
        .padding(.top, 8)
        .padding(.bottom, -4)
    }
}

/// A flow's lines (the design's `.steps`): a numbered circle per line, ticked once it ran, ink while it runs, the flag when
/// it failed with its why and the one fix offered.
/// His browsers: the default one opens a sign-in or a payment, where his passwords are; Safari and Chrome, when installed
/// and not the default, are offered for the same page.
enum Browser {
    static func open(_ page: URL) { NSWorkspace.shared.open(page) }

    /// Safari and Chrome as this Mac has them, without the one that opens pages already.
    static func others(for page: URL) -> [(name: String, app: URL)] {
        let usual = NSWorkspace.shared.urlForApplication(toOpen: page)?.standardizedFileURL
        return [("Safari", "com.apple.Safari"), ("Chrome", "com.google.Chrome")].compactMap { name, id in
            guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id),
                app.standardizedFileURL != usual
            else { return nil }
            return (name, app)
        }
    }

    static func open(_ page: URL, in app: URL) {
        NSWorkspace.shared.open([page], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
    }
}

/// "Opened in your browser.", and a small link per other browser for the same page.
struct OpenedInBrowser: View {
    let page: URL

    var body: some View {
        HStack(spacing: 12) {
            Text("Opened in your browser.").foregroundStyle(Brand.muted)
            ForEach(Browser.others(for: page), id: \.name) { other in
                Button("Open in \(other.name) instead") { Browser.open(page, in: other.app) }
                    .buttonStyle(.plain)
                    .underline()
                    .foregroundStyle(Brand.fg)
            }
        }
        .font(Brand.sans(13))
    }
}

struct FlowLinesView: View {
    let flow: Flow
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(flow.lines.enumerated()), id: \.offset) { index, line in
                VStack(alignment: .leading, spacing: 6) {
                    StepLine(number: index + 1, words: line.text, wait: line.wait, state: state(index))
                    if index == flow.at, !flow.failed, let page = flow.opened {
                        OpenedInBrowser(page: page).padding(.leading, 36)
                    }
                    if index == flow.at, let why = flow.why {
                        HStack(spacing: 10) {
                            Text(why).font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
                            Chip(words: line.fix, small: true, act: retry)
                        }
                        .padding(.leading, 36)
                    }
                }
            }
        }
    }

    private func state(_ index: Int) -> StepLine.State {
        index < flow.at ? .done : index > flow.at ? .later : flow.failed ? .failed : .now
    }
}

/// One line of steps run in order (the design's `.steps li`): its number in a disc, a tick once it ran, the ink disc with
/// a spinner and how long while it runs, the flag on one that failed.
struct StepLine: View {
    enum State { case done, now, failed, later }
    let number: Int
    let words: String
    var wait: String?
    let state: State

    var body: some View {
        HStack(spacing: 12) {
            Circle()
                .fill(
                    state == .done ? Brand.ok : state == .now ? Brand.fg : state == .failed ? Brand.flag : Brand.glass
                )
                .frame(width: 24, height: 24)
                .overlay {
                    Text(state == .done ? "✓" : state == .failed ? "!" : "\(number)")
                        .font(Brand.sans(12.5, 650))
                        .foregroundStyle(state == .later ? Brand.fg : Brand.on)
                }
            Text(words).font(Brand.sans(15)).foregroundStyle(state == .done ? Brand.muted : Brand.fg)
            Spacer(minLength: 0)
            if state == .now {
                HStack(spacing: 6) {
                    Spinner()
                    if let wait { Text(wait).font(Brand.sans(13)).foregroundStyle(Brand.muted) }
                }
            }
        }
        .animation(.easeOut(duration: 0.25), value: state)
    }
}

/// A source's row (the design's `.irow`): its tick, its app's icon, its name, the ask it answers, its privacy line or its
/// why, and where it stands.
struct SourceRow: View {
    let integration: Integration
    /// Whether he ticked it: a row that is on shows ticked, and one that is off takes his tap.
    let ticked: Bool
    /// Why it failed when Life tried it here, which beats what the list said before.
    var why: String?
    let act: () -> Void
    var fix: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            RoundedRectangle(cornerRadius: 6)
                .fill(ticked ? Brand.fg : Brand.tint)
                .frame(width: 20, height: 20)
                .overlay {
                    if ticked { Text("✓").font(Brand.sans(12, 650)).foregroundStyle(Brand.on) }
                }
                .padding(.top, 8)
            Integration.icon(integration.icon, size: 32)
            VStack(alignment: .leading, spacing: 3) {
                Text(integration.name).font(Brand.sans(16, 650))
                Text("“\(integration.value.ask)” ").font(Brand.sans(13.5))
                    + Text(integration.value.answer).font(Brand.sans(13.5)).foregroundColor(Brand.muted)
                if let told = why ?? (integration.state == .broken ? integration.why : nil) {
                    HStack(alignment: .top, spacing: 10) {
                        Text(told).font(Brand.sans(13.5)).foregroundStyle(Brand.flag)
                        if integration.needsFullDiskAccess {
                            Chip(words: "Open System Settings", small: true) { fix?() }
                        }
                    }
                } else {
                    PrivacyLine(integration.privacy)
                }
            }
            Spacer(minLength: 0)
            state.padding(.top, 6)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: act)
    }

    /// Where it stands: ticked while it works, the flag when it broke, the spinner while it connects, and the wait in blue
    /// while macOS or his phone holds it.
    @ViewBuilder private var state: some View {
        Group {
            switch integration.state {
            case .working: Text("✓").foregroundStyle(Brand.ok)
            case .broken: Text("!").foregroundStyle(Brand.flag)
            case .connecting: Spinner()
            case .waitingOnUser: Text("In System Settings").foregroundStyle(Brand.ai)
            default: Text("")
            }
        }
        .font(Brand.sans(13.5, 650))
        .frame(minHeight: 22)
    }
}

/// A numbered line of the phone step (the design's `.num`): its number in a small circle, and what to do.
struct NumberedStep: View {
    let n: Int
    let words: String

    var body: some View {
        HStack(spacing: 10) {
            Text("\(n)")
                .font(Brand.sans(12, 650))
                .foregroundStyle(Brand.fg)
                .frame(width: 22, height: 22)
                .background(Brand.glass, in: Circle())
            Text(words).font(Brand.sans(13.5)).fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Brand.muted)
    }
}

/// The pairing code (the design's `.qr`): its squares crisp on the cream card, the quiet zone a camera needs.
struct QRCode: View {
    let image: NSImage

    var body: some View {
        Image(nsImage: image)
            .interpolation(.none)
            .resizable()
            .scaledToFit()
            .frame(width: 148, height: 148)
            .padding(10)
            .background(Brand.fg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}

/// The TestFlight invite as it lands in his mail (the design's `.mail`): a light card on Life's dark page, in the light theme's tokens.
struct MailMock: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("From TestFlight · now").font(Brand.sans(11.5)).foregroundStyle(Brand.Light.muted)
            Text("You're invited to test Life").font(Brand.sans(13, 650)).foregroundStyle(Brand.Light.fg)
            HStack(spacing: 10) {
                Image(nsImage: Brand.lifeL)
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 18, height: 18)
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(Brand.Light.ai, in: RoundedRectangle(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 1) {
                    Text("Life").font(Brand.sans(13, 650))
                    Text("for iPhone").font(Brand.sans(11.5))
                }
                .foregroundStyle(Brand.Light.fg)
            }
            Text("View in TestFlight")
                .font(Brand.sans(12.5, 650))
                .foregroundStyle(.white)
                .padding(.horizontal, 14)
                .frame(height: 28)
                .background(Brand.Light.ai, in: Capsule())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(Brand.Light.bg, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}

/// The recovery key, shown once (the design's `.key`): mono, spaced, centred on the paper colour.
struct KeyBlock: View {
    let key: String

    var body: some View {
        Text(key)
            .font(Brand.mono(19))
            .tracking(19 * 0.06)
            .frame(maxWidth: .infinity)
            .padding(18)
            .background(Brand.paper, in: RoundedRectangle(cornerRadius: Brand.block))
    }
}

/// Step 3's three answers (`init --engine`'s own names): where his words go, and what each costs.
enum AIPick: String, CaseIterable, Identifiable {
    case claude
    case openrouter
    case both

    var id: String { rawValue }

    /// The card's name: the plan he is on, not the company's model.
    var name: String {
        switch self {
        case .claude: "Claude"
        case .openrouter: "DeepSeek"
        case .both: "Both"
        }
    }

    /// Where his words go, in one line, as the design says it.
    var line: String {
        switch self {
        case .claude:
            "Your words go to Anthropic. Uses your Claude Pro or Max plan; usually the best answers."
        case .openrouter:
            "Your words go to OpenRouter, then to DeepSeek V4.1 Flash, only at providers that keep nothing."
        case .both:
            "Your memory on DeepSeek, Life's agents on Claude. Your words go to both."
        }
    }

    /// What it costs, at the card's right.
    var fig: String {
        switch self {
        case .claude: "in your plan"
        case .openrouter: "$5–20"
        case .both: ""
        }
    }

    var figSmall: String? { self == .openrouter ? "a month, by use" : nil }
}

/// A cloud folder the helper offers a copy in (`life backup folders`), named as he knows it, with what its volume has free when it can be read.
struct CloudFolder: Decodable, Identifiable {
    let name: String
    let path: String
    let free: String?

    var id: String { path }
}

/// One line of a flow: what it does, how long he may wait for it, and the one fix offered when it fails.
struct FlowLine {
    var text: String
    var wait = ""
    /// What to say when it fails without words of its own, and the one chip that runs it again.
    var why = ""
    var fix = ""
    /// Runs it, and how it ended.
    var run: @MainActor () async -> Outcome = { .done }

    /// How a line ended: done, or failed with the words to show (`nil` when the line's own `why` says it).
    enum Outcome {
        case done
        case failed(String?)
    }
}

/// A flow's progress: its lines in order, the one running, and, when one failed, his why until its fix runs it again.
@MainActor @Observable
final class Flow {
    var lines: [FlowLine]
    var at: Int
    var why: String?
    var running = false
    /// The page the running line opened in his browser: the step offers his other browsers for it.
    var opened: URL?

    init(lines: [FlowLine], at: Int = 0) {
        self.lines = lines
        self.at = at
    }

    /// Whether every line has run: the flow's answer is there.
    var done: Bool { at >= lines.count }

    /// Whether the line now showing failed: the flow stopped on it.
    var failed: Bool { why != nil }
}

/// The pairing link as a QR code: the system's generator, its squares dark, so the page's cream shows between them (and
/// stays the quiet zone a camera needs).
enum QR {
    static func image(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let code = filter.outputImage,
            // The generator draws black squares on white; the white becomes nothing, so the page's cream shows between them.
            let drawn = CIContext().createCGImage(
                code.applyingFilter(
                    "CIFalseColor",
                    parameters: ["inputColor0": CIColor.black, "inputColor1": CIColor.clear]),
                from: code.extent)
        else { return nil }
        return NSImage(cgImage: drawn, size: NSSize(width: drawn.width, height: drawn.height))
    }
}

extension Data {
    /// Base64 as OAuth exchanges it: URL-safe letters, no padding.
    var base64URL: String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
