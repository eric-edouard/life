import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct VoiceMoment: Identifiable {
    let id: Int
    let clip: RequestForOwner.Clip
}

/// The voices he took out of one card, in the order he did; they never apply to another card.
struct TakenOutVoices {
    var ref: String?
    var voices: [String] = []
}

/// Where the next moment comes from and the last one goes. A reference, because a view being removed keeps the values it
/// was last drawn with: it would leave the way of the move before this one.
private final class MomentCourse {
    private(set) var entry = CGSize.zero
    private(set) var exit = CGSize.zero

    func set(entry: CGSize, exit: CGSize) { (self.entry, self.exit) = (entry, exit) }
}

private struct MomentTravel: Transition {
    let course: MomentCourse

    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .offset(away(in: phase))
            .opacity(phase.isIdentity ? 1 : 0)
    }

    private func away(in phase: TransitionPhase) -> CGSize {
        switch phase {
        case .willAppear: course.entry
        case .identity: .zero
        case .didDisappear: course.exit
        }
    }
}

struct VoiceClipPager: View {
    var isDimmedBeforePlay = false
    private static let dotSize: CGFloat = 6
    private static let activeDotWidth: CGFloat = 18
    private static let pagerButtonSize: CGFloat = 28
    private static let travel: CGFloat = 24

    /// The moments kept, never empty.
    let moments: [VoiceMoment]
    let leftOutCount: Int
    /// His answer waits to be sent: what is left out is settled.
    let isLocked: Bool
    @Binding var index: Int
    let canTakeOut: (VoiceMoment) -> Bool
    let takeOut: (VoiceMoment) -> Void
    let putBack: () -> Void
    let onStopPlayback: () -> Void

    @State private var dragOffset: CGFloat = 0
    @State private var course = MomentCourse()
    @State private var moves = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var safeIndex: Int { min(max(0, index), max(0, moments.count - 1)) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            momentCard
            if leftOutCount > 0 { leftOutStrip.appears() }
        }
        .haptic(.selection, trigger: moves)
    }

    private var momentCard: some View {
        let moment = moments[safeIndex]
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ReadAlong(
                source: .init(moment.clip),
                isDimmedBeforePlay: isDimmedBeforePlay,
                isVoiceCard: true,
                transcriptFont: .threadBody,
                wordRowSpacing: 4
            )
            .offset(x: reduceMotion ? 0 : dragOffset)
            .id(moment.id)
            .transition(clipTransition)

            if moments.contains(where: canTakeOut) {
                QuietChip("Different voice") { takeOutShown() }
                    .disabled(!canTakeOut(moment))
                    .identified(AID.voicesTakeOut)
                    // Under the words, past Play.
                    .padding(.leading, Metrics.tapTarget + Metrics.Spacing.m)
                    .appears(Motion.fade)
            }

            if moments.count > 1 { pagerRow.appears(Motion.fade) }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
        .clipped()
        .contentShape(.rect)
        .gesture(moments.count > 1 ? swipeGesture : nil)
    }

    private var pagerRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.compact) {
                ForEach(Array(moments.enumerated()), id: \.element.id) { i, _ in
                    Button {
                        go(to: i)
                    } label: {
                        Capsule()
                            .fill(i == safeIndex ? Palette.fg : Palette.muted.opacity(0.35))
                            .frame(
                                width: i == safeIndex ? Self.activeDotWidth : Self.dotSize,
                                height: Self.dotSize
                            )
                            .padding(.vertical, Metrics.Spacing.s)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Moment \(i + 1) of \(moments.count)")
                }
            }
            .motion(Motion.rise, value: safeIndex)

            Spacer(minLength: 0)

            HStack(spacing: Metrics.Spacing.xs) {
                Text("\(safeIndex + 1) / \(moments.count)")
                    .font(.metaStrong)
                    .monospacedDigit()
                    .foregroundStyle(Palette.muted)
                    .contentTransition(.numericText())

                pagerArrow(isNext: false, isDisabled: safeIndex == 0, label: "Previous moment") {
                    go(to: safeIndex - 1)
                }
                pagerArrow(isNext: true, isDisabled: safeIndex >= moments.count - 1, label: "Next moment") {
                    go(to: safeIndex + 1)
                }
            }
        }
    }

    /// What he took out, quiet under the card it came from, with the way back.
    private var leftOutStrip: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            Text("\(leftOutCount) left out")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .contentTransition(.numericText())
                .padding(.leading, Metrics.Spacing.l)
                .padding(.trailing, isLocked ? Metrics.Spacing.l : Metrics.Spacing.zero)
            if !isLocked {
                QuietChip(title: "Put back") { putBackLast() }
                    .identified(AID.voicesPutBack)
            }
        }
        .frame(minHeight: Metrics.tapTarget)
        .pillFill(Palette.tint)
    }

    private var clipTransition: AnyTransition {
        if reduceMotion { return Motion.fade }
        let travels = AnyTransition(MomentTravel(course: course))
        return .asymmetric(insertion: travels.animation(Motion.rise), removal: travels.animation(Motion.leave))
    }

    /// The moment sinks towards "left out" as the next one comes in from its side.
    private func takeOutShown() {
        onStopPlayback()
        let isLast = safeIndex == moments.count - 1
        course.set(
            entry: CGSize(width: isLast ? -Self.travel : Self.travel, height: 0),
            exit: CGSize(width: 0, height: Self.travel))
        moves += 1
        takeOut(moments[safeIndex])
    }

    /// It rises back from "left out" to its place.
    private func putBackLast() {
        onStopPlayback()
        course.set(entry: CGSize(width: 0, height: Self.travel), exit: CGSize(width: 0, height: -Self.travel))
        moves += 1
        putBack()
    }

    private var swipeGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .local)
            .onChanged { value in
                guard abs(value.translation.width) > abs(value.translation.height) else { return }
                let dx = value.translation.width
                let atStart = safeIndex == 0 && dx > 0
                let atEnd = safeIndex == moments.count - 1 && dx < 0
                dragOffset = (atStart || atEnd) ? dx * 0.22 : dx * 0.65
            }
            .onEnded { value in
                let dx = value.translation.width
                let predicted = value.predictedEndTranslation.width
                if (dx < -44 || predicted < -90), safeIndex < moments.count - 1 {
                    dragOffset = 0
                    go(to: safeIndex + 1)
                } else if (dx > 44 || predicted > 90), safeIndex > 0 {
                    dragOffset = 0
                    go(to: safeIndex - 1)
                } else {
                    Motion.animate(Motion.thumbHome) { dragOffset = 0 }
                }
            }
    }

    private func go(to target: Int) {
        let clamped = min(max(0, target), moments.count - 1)
        guard clamped != safeIndex else { return }
        onStopPlayback()
        let way = clamped > safeIndex ? Self.travel : -Self.travel
        course.set(entry: CGSize(width: way, height: 0), exit: CGSize(width: -way, height: 0))
        Motion.animate(Motion.rise) {
            index = clamped
        }
    }

    private func pagerArrow(isNext: Bool, isDisabled: Bool, label: String, action: @escaping () -> Void)
        -> some View
    {
        Button(action: action) {
            Glyph(.back, size: 13)
                .rotationEffect(.degrees(isNext ? 180 : 0))
                .foregroundStyle(Palette.fg)
                .opacity(isDisabled ? 0.25 : 0.85)
                .frame(width: Self.pagerButtonSize, height: Self.pagerButtonSize)
                .background(Palette.fg.opacity(Metrics.Opacity.wash), in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .accessibilityLabel(label)
    }
}

// MARK: - Focused Search & Create Sheet (presented via OutsideThread)
