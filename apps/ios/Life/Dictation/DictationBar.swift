import FieldDictation
import LifeUI
import SwiftUI

extension EnvironmentValues {
    /// What the dictation bar takes over a page's foot while it shows: a page's own pill there stands over it.
    @Entry var dictationBarRoom: CGFloat = 0
}

/// A dictation said to Life, while he uses the rest of the app: that it still hears him, its time and his last words,
/// Stop, Send, and the way back; then, a moment, where his words went. It floats over the foot of the page in front
/// (`dictationBarOverFoot`) and moves nothing there. `RootView` places it, alone, and never over Life's thread, whose
/// field says all of it (the owner's pick, 1 Jan 2027: `docs/design/2027-01-01-dictation-everywhere/visual.html`).
struct DictationBar: View {
    static let height = Metrics.tapTarget + 2 * Metrics.Spacing.compact
    static let room = height + Metrics.Spacing.s
    private static let stream: CGFloat = 44
    /// His last words keep to one line, so the bar never grows while he talks; large text leaves them out.
    private static let wordLines = 1

    let dictations: LifeDictations
    let isAway: Bool
    let open: () -> Void

    @Environment(\.toastLeadingInset) private var leadingInset
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The screen's own room at the bottom, without the keyboard's.
    @State private var screenRoom: CGFloat = 0

    private var dictation: Dictation { dictations.thread.dictation }
    private var isRunning: Bool { dictations.isThreadRunning }
    /// Over the page's field, which keeps `Spacing.l` clear above it.
    private var lift: CGFloat {
        max(dictations.bottomRoom - screenRoom - Metrics.Spacing.l, 0) + Metrics.Spacing.s
    }

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            Spacer(minLength: 0)
            if isAway, dictations.hasBar {
                ZStack {
                    if isRunning {
                        running.transition(.blurReplace)
                    } else if let ending = dictations.ending {
                        ended(ending).transition(.blurReplace)
                    }
                }
                .frame(minHeight: Self.height)
                .glassEffect(.bar.interactive(), in: .capsule)
                .frame(maxWidth: Metrics.phoneWidth)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.bottom, lift)
                .motion(Motion.keyboardRoom, value: lift)
                .appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.leading, leadingInset)
        .motion(Motion.toast, value: isAway && dictations.hasBar)
        .motion(Motion.toast, value: isRunning)
        .motion(Motion.toast, value: dictations.ending)
        .onGeometryChange(for: CGFloat.self) {
            $0.safeAreaInsets.bottom
        } action: {
            screenRoom = $0
        }
        .ignoresSafeArea(.keyboard)
    }

    private var running: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Button(action: open) {
                HStack(spacing: Metrics.Spacing.s) {
                    DictationStream(dictation: dictation).frame(width: Self.stream)
                        .opacity(dictation.phase == .writing ? Metrics.Opacity.earlier : 1)
                    DictationClock(dictation: dictation)
                    if dictation.phase != .writing, !typeSize.isAccessibilitySize {
                        // Its end is what he said last.
                        Text(dictation.heardSoFar ?? "Listening").font(.line).foregroundStyle(Palette.muted)
                            .lineLimit(Self.wordLines).truncationMode(.head)
                            .contentTransition(.opacity)
                            .motion(Motion.standard, value: dictation.heardSoFar)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Dictating to Life")
            .accessibilityValue(dictation.heardSoFar ?? "")
            .accessibilityHint("Opens Life’s chat")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { open() }
            .accessibilityIdentifier(AID.dictationBar)
            HStack(spacing: Metrics.Spacing.xs) {
                DictationMic(
                    dictation: dictation, canSend: true, start: { /* only ever under way here */  }, isCard: true
                )
                .frame(width: Metrics.tapTarget)
                // Sent: Send alone says so. Its room stays.
                .opacity(dictation.isSending ? 0 : 1)
                .allowsHitTesting(!dictation.isSending)
                .accessibilityHidden(dictation.isSending)
                SendKey(
                    dictation: dictation, isLit: dictation.phase == .starting || dictation.phase == .listening,
                    send: { /* only ever under way here */  }, isCard: true, width: Metrics.tapTarget)
            }
        }
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, Metrics.Spacing.xs)
    }

    private func ended(_ ending: LifeDictations.Ending) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(ending.isProblem ? .alert : .tick, size: 16)
                .foregroundStyle(ending.isProblem ? Palette.flag : Palette.ok)
            Text(ending.words).font(.lineStrong).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            if ending != .sent { QuietChip("Open", action: open).fixedSize() }
        }
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, ending == .sent ? Metrics.Spacing.l : Metrics.Spacing.s)
        .accessibilityElement(children: .contain)
        .task(id: ending) {
            AccessibilityNotification.Announcement(ending.words).post()
            do { try await Task.sleep(for: .seconds(ending.isProblem ? 8 : 4)) } catch { return }
            dictations.ending = nil
        }
    }
}

extension LifeDictations {
    /// Something for the bar to say, wherever he is.
    var hasBar: Bool { isThreadRunning || ending != nil }
}

extension LifeDictations.Ending {
    fileprivate var words: String {
        switch self {
        case .kept: "In Life’s chat"
        case .sent: "Sent to Life"
        case .notSent: "Not sent, it’s in Life’s chat"
        case .failed(let why): why
        }
    }
    fileprivate var isProblem: Bool {
        switch self {
        case .kept, .sent: false
        case .notSent, .failed: true
        }
    }
}
