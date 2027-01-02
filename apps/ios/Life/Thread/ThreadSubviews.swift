import CaptureTypes
import Glance
import Incidents
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import ServerAPI
import SwiftUI

@Observable final class SentBubbleLaunch {
    private(set) var turn: UUID?
    private(set) var distance: CGFloat = 0

    func go(_ turn: UUID, from distance: CGFloat) {
        (self.turn, self.distance) = (turn, max(Metrics.Spacing.xxl, distance))
    }
    func landed(_ turn: UUID) { if self.turn == turn { self.turn = nil } }
}

/// Launches a freshly sent owner bubble straight up from the composer (`BubbleTravel`), in sight all the way: unseen only
/// until the thread has made room for it. One that is never launched (he scrolled, or sent another) is simply there.
struct SentBubbleArrival: ViewModifier {
    let turn: UUID
    let isNew: Bool
    let launch: SentBubbleLaunch
    @State private var isLanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let isLaunched = launch.turn == turn
        let isThere = isLanded || !(isNew || isLaunched)
        content
            .opacity(isThere || (isLaunched && !reduceMotion) ? 1 : 0)
            .modifier(BubbleTravel(way: .fromField, isThere: isThere || reduceMotion, distance: launch.distance))
            .onChange(of: isLaunched, initial: true) {
                guard isLaunched, !isLanded else { return }
                withAnimation(reduceMotion ? Motion.standard : Motion.turn) { isLanded = true }
                launch.landed(turn)
            }
    }
}

/// A turn, drawn again only when what the thread passes it changes (what it reads itself, like words streaming in, still
/// redraws it): without this, each step of a scroll laid out every long answer drawn.

extension ThreadView {
    struct UnchangedTurn<Content: View>: View, Equatable {
        let turn: ThreadTimeline.Turn
        let isLatest: Bool
        let isLatestAsk: Bool
        let isNew: Bool
        let isLastOwnerBubble: Bool
        let tracksUnreadAnswerStart: Bool
        let hasResponse: Bool
        let isVoiceConfirmed: Bool
        let canStop: Bool
        let isStopping: Bool
        let questions: [AskedQuestion]
        let hasReplyDirectlyBelow: Bool
        let suppressesWorkingLine: Bool
        let gap: CGFloat
        /// A reminder's row says "Tomorrow" and "Done at 9:04" by the day.
        let today: Date
        @ViewBuilder let content: () -> Content

        var body: some View { content() }

        nonisolated static func == (a: Self, b: Self) -> Bool {
            a.turn == b.turn && a.isLatest == b.isLatest && a.isLatestAsk == b.isLatestAsk && a.isNew == b.isNew
                && a.isLastOwnerBubble == b.isLastOwnerBubble
                && a.tracksUnreadAnswerStart == b.tracksUnreadAnswerStart && a.hasResponse == b.hasResponse
                && a.isVoiceConfirmed == b.isVoiceConfirmed && a.canStop == b.canStop && a.isStopping == b.isStopping
                && a.questions == b.questions && a.hasReplyDirectlyBelow == b.hasReplyDirectlyBelow
                && a.suppressesWorkingLine == b.suppressesWorkingLine && a.gap == b.gap && a.today == b.today
        }
    }

    /// What Life does and says for one of his asks.

    struct VoiceExchangeLine: View {
        var body: some View {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.wave, size: 12)
                    .accessibilityHidden(true)
                Text("Answered by the voice")
            }
            .font(.meta)
            .foregroundStyle(Palette.muted)
            .accessibilityElement(children: .combine)
        }
    }

    /// An agent's late reply: his ask as a quiet line (it takes him back to it), then the reply.
    struct LateReplyView: View {
        let late: ThreadEntry
        /// The ask it answers; nil when it is older than what this phone holds.
        let origin: ThreadEntry?
        let actions: BlockActions
        let goBack: (UUID) -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if let origin {
                    Button {
                        goBack(origin.id)
                    } label: {
                        Text(origin.words).font(.threadSecondary).foregroundStyle(Palette.muted).lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.plain)
                }
                if let text = late.answer {
                    let parts = AnswerPart.parts(of: text)
                    AnswerWithActions(entry: late, parts: parts) {
                        AnswerView(parts: parts, actions: actions, allowsVisual: true)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// A queued ask waiting for the active turn to finish: faded owner bubble with inline Send now, Edit and Cancel.
    struct QueuedAskRow: View {
        let queued: LifeThread.QueuedAsk
        let sendNow: () -> Void
        let edit: () -> Void
        let cancel: () -> Void

        var body: some View {
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                ThreadTurnQuestion(words: queued.words, files: queued.files)
                    .opacity(Metrics.Opacity.dim)
                HStack(spacing: Metrics.Spacing.m) {
                    Text("Queued")
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                    Button(action: sendNow) {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Glyph(.send, size: 12)
                            Text("Send now")
                        }
                        .font(.meta)
                        .foregroundStyle(Palette.fg)
                    }
                    .buttonStyle(.plain)
                    Button(action: edit) {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Glyph(.pencil, size: 12)
                            Text("Edit")
                        }
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                    }
                    .buttonStyle(.plain)
                    Button(action: cancel) {
                        Glyph(.close, size: 13)
                            .foregroundStyle(Palette.muted)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Cancel queued message")
                }
                .padding(.trailing, Metrics.Spacing.xs)
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }

    /// Resume control under a paused pendant press, shown only on the phone holding the pendant.
    /// Uses the existing `capture.resume()`, gives way to "Recording again" once recording, and shows the existing
    /// failure reason if resume fails.
    struct PausedPressResumeControl: View {
        let capture: CaptureStore
        @State private var sawPaused = false
        @Environment(\.accessibilityReduceMotion) private var reduceMotion

        private var resumeFailure: RecordingFailure? {
            if case .failed(let failure, _) = capture.status.recording, failure.intent == .resume { return failure }
            return nil
        }

        private var isPaused: Bool {
            if case .paused = capture.status.recording { return true }
            return false
        }

        private var isResuming: Bool {
            if case .resumeRequested = capture.status.recording { return true }
            return false
        }

        private var isRecording: Bool {
            if case .recording = capture.status.recording { return true }
            return false
        }

        private func resume() {
            sawPaused = true
            Task { await capture.resume() }
        }

        var body: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if isPaused || isResuming || resumeFailure != nil {
                    ActionPill(
                        isCompact: true,
                        title: PressCopy.resumeRecording,
                        isFilled: true,
                        isBusy: isResuming
                    ) {
                        resume()
                    }
                    .frame(minHeight: Metrics.tapTarget)
                    if let failure = resumeFailure {
                        SettingsFailure(
                            text: CaptureCondition.recordingControlFailed(failure).means(for: CaptureStore.pairedKind))
                    }
                } else if isRecording, sawPaused {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.tick, size: 14)
                            .foregroundStyle(Palette.ok)
                        Text(PressCopy.recordingAgain)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .onAppear {
                if isPaused || isResuming || resumeFailure != nil { sawPaused = true }
            }
            .onChange(of: capture.status.recording) { _, state in
                if case .paused = state { sawPaused = true }
            }
            .animation(reduceMotion ? Motion.yields : Motion.standard, value: capture.status.recording)
        }
    }
}
