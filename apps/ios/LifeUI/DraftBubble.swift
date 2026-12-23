import LifeWire
import SwiftUI

/// One of his messages while it is Life's draft: the same view from the tap that asks for it until its message takes its
/// place. Life's step shimmers in it in the network's colour; the words land and it grows once to hold them; sent, its
/// dashes and wash give way to the sent fill where it stands. Its insides are a sent bubble's (`TextBubble`) and
/// its foot joins them at Send, so nothing moves when the message replaces it.
struct DraftBubble<Content: View>: View {
    let look: ChatLook
    var isFirstOfRun = true
    var isLastOfRun = true
    /// He sent it: solid, whatever its delivery says yet.
    let isSolid: Bool
    /// What Life is doing while it writes; nil once there are words.
    var step: String?
    /// Life changes these words: they stand, dimmed, until the new ones land.
    var isChanging = false
    /// He edits another message of the draft: this one steps back.
    var isAside = false
    /// A tap on it: his edit.
    var tap: (() -> Void)?
    @ViewBuilder var content: Content

    var body: some View {
        let shape = look.bubble(isMine: true, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
        ZStack(alignment: .topLeading) {
            if let step {
                StepShimmer(words: step, colour: look.accent).appears(Motion.fade)
            } else {
                content.opacity(isChanging ? Metrics.Opacity.dim : 1).appears(Motion.fade)
            }
        }
        .foregroundStyle(look.ink(isSolid ? .sent : .washed))
        .padding(.horizontal, ChatLook.insetX).padding(.vertical, ChatLook.insetY)
        .background {
            shape.fill(look.fill(.washed))
                .overlay {
                    shape.strokeBorder(look.accent.opacity(Metrics.Opacity.pending), style: ChatLook.dashed)
                }
                .opacity(isSolid ? 0 : 1)
            shape.fill(look.fill(.sent)).opacity(isSolid ? 1 : 0)
        }
        .clipShape(shape)
        .contentShape(shape)
        .onTapGesture { tap?() }
        .accessibilityAddTraits(.isButton).accessibilityRemoveTraits(tap == nil ? .isButton : [])
        .animation(Motion.undrafted, value: isSolid)
        .opacity(isAside ? Metrics.Opacity.pending : 1)
        .motion(Motion.standard, value: isChanging)
        .motion(Motion.standard, value: isAside)
        .motion(Motion.turn, value: step == nil)
    }
}

/// Life's step in the bubble, one cross-fading into the next where it stands, a light running across it. It takes a full
/// message's width and two lines whatever it says, so steps come and go without the bubble changing size (the owner,
/// 23 Dec 2026).
private struct StepShimmer: View {
    let words: String
    let colour: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack(alignment: .leading) {
            line.id(words).appears(Motion.fade)
        }
        .motion(Motion.standard, value: words)
        .font(.body15)
        .foregroundStyle(colour)
        .opacity(reduceMotion ? 1 : Metrics.Opacity.pending)
        .overlay {
            if !reduceMotion {
                TimelineView(.animation) { frame in
                    let through =
                        frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Motion.shimmer)
                        / Motion.shimmer
                    let at = -0.3 + 1.6 * through
                    line.font(.body15).foregroundStyle(colour)
                        .mask {
                            LinearGradient(
                                stops: [
                                    .init(color: .clear, location: at - 0.25), .init(color: .black, location: at),
                                    .init(color: .clear, location: at + 0.25),
                                ], startPoint: .leading, endPoint: .trailing)
                        }
                }
                .accessibilityHidden(true)
            }
        }
    }

    private var line: some View {
        Text(words).lineLimit(2, reservesSpace: true).frame(maxWidth: .infinity, alignment: .topLeading)
    }
}

/// A drafted message's words with a sent message's foot after their last line, wrapping under them when the line is full
/// (`TextBubble`). A draft has no time, so the bubble fits its words; sent, it grows once to hold the foot.
struct DraftWords: View {
    let text: Text
    let look: ChatLook
    let reveal: DraftReveal
    /// When it goes; nil where the draft is not a message of a chat page (the notification): no foot.
    let time: String?
    /// Nil while it is a draft; then whether its network has it.
    let isConfirmed: Bool?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                words
                foot
            }
            VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
                words.frame(maxWidth: .infinity, alignment: .leading)
                foot
            }
        }
        .font(.body15)
    }

    private var words: some View {
        SweptText(text, from: reveal.start).contentTransition(.identity).opacity(reveal == .waiting ? 0 : 1)
    }

    @ViewBuilder private var foot: some View {
        if let time, isConfirmed != nil {
            HStack(spacing: Metrics.Spacing.xs) {
                Text(time).monospacedDigit()
                ZStack {
                    Glyph(.clock, size: Metrics.pieSmall).opacity(isConfirmed == true ? 0 : 1)
                    Glyph(.tick, size: Metrics.Chat.badge * 0.75).opacity(isConfirmed == true ? 1 : 0)
                }
            }
            .font(.meta)
            .foregroundStyle(look.ink(.sent).opacity(Metrics.Opacity.dim * 1.4))
            .fixedSize()
            .accessibilityHidden(true)
            .appears(Motion.fade)
        }
    }
}

/// How a draft's words come to the page.
public enum DraftReveal: Sendable, Equatable {
    /// They were there.
    case still
    /// They just landed and their sweep starts with the next frame: laid out, not drawn yet.
    case waiting
    case sweeping(from: Date)

    /// Each next message's words start with its bubble, one beat after the one before.
    func after(_ bubble: Int) -> Self {
        guard case .sweeping(let start) = self else { return self }
        return .sweeping(from: start.addingTimeInterval(Double(bubble) * Self.beat))
    }
    static let beat = 0.08

    var start: Date? { if case .sweeping(let start) = self { start } else { nil } }
}
