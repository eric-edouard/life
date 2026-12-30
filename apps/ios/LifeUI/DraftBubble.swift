import LifeWire
import SwiftUI

/// One of his messages while it is Life's draft: the same view from the tap that asks for it until its message takes its
/// place. Life's step shimmers in it in the network's colour; the words land and it grows once to hold them; sent, its
/// dashes and wash give way to the sent fill where it stands. Its insides are a sent bubble's (`TextBubble`),
/// so nothing moves when the message replaces it.
struct DraftBubble<Content: View>: View {
    let look: ChatLook
    var isFirstOfRun = true
    var isLastOfRun = true
    /// He sent it: solid, whatever its delivery says yet.
    let isSolid: Bool
    /// What Life is doing while it writes; nil once there are words.
    var step: String?
    /// Life changes these words: they stand, muted, a light running through them, until the new ones land.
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
                StepShimmer(words: step, colour: look.accent).appears(Motion.replaces)
            } else {
                content.beingRewritten(isChanging).appears(
                    .asymmetric(insertion: Motion.fade, removal: .opacity.animation(Motion.leave)))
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
        // One piece: as a message over it lands, a translation inside it would travel alone and come back.
        .geometryGroup()
        .contentShape(shape)
        .gesture(edit, isEnabled: tap != nil)
        .accessibilityAddTraits(tap == nil ? [] : .isButton)
        .animation(Motion.undrafted, value: isSolid)
        .opacity(isAside ? Metrics.Opacity.pending : 1)
        .motion(Motion.standard, value: isChanging)
        .motion(Motion.standard, value: isAside)
        .motion(Motion.turn, value: step == nil)
    }

    private var edit: some Gesture { TapGesture().onEnded { tap?() } }
}

/// Life's step in the middle of the bubble, one cross-fading into the next, a light running across it. It takes a full
/// message's width and two lines whatever it says, so steps come and go without the bubble changing size (the owner,
/// 23 Dec 2026).
private struct StepShimmer: View {
    let words: String
    let colour: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Text(verbatim: " ").lineLimit(2, reservesSpace: true).frame(maxWidth: .infinity).hidden()
            .overlay {
                ZStack { lit.id(words).appears(Motion.fade) }.motion(Motion.standard, value: words)
            }
            .font(.body15)
            .foregroundStyle(colour)
    }

    /// The light crosses the words themselves, however short they are.
    private var lit: some View {
        line
            .opacity(reduceMotion ? 1 : Metrics.Opacity.pending)
            .overlay {
                if !reduceMotion {
                    TimelineView(.animation) { frame in
                        let through =
                            frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Motion.shimmer)
                            / Motion.shimmer
                        let at = -0.3 + 1.6 * through
                        line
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
        Text(words).lineLimit(2).multilineTextAlignment(.center)
    }
}

/// Words Life is rewriting: muted where they stand, the shimmer of a step running through them (muted alone under Reduce
/// Motion), so a change shows he was heard without moving anything (the owner, 23 Dec 2026).
private struct BeingRewritten: ViewModifier {
    let isOn: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content.mask {
            ZStack {
                Color.black.opacity(isOn ? Metrics.Opacity.dim : 1)
                if isOn, !reduceMotion {
                    TimelineView(.animation) { frame in
                        let through =
                            frame.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: Motion.shimmer)
                            / Motion.shimmer
                        let at = -0.3 + 1.6 * through
                        LinearGradient(
                            stops: [
                                .init(color: .clear, location: at - 0.25), .init(color: .black, location: at),
                                .init(color: .clear, location: at + 0.25),
                            ], startPoint: .leading, endPoint: .trailing)
                    }
                    .transition(.opacity)
                }
            }
            // A mask cuts at its own edge: room for what overhangs the words.
            .padding(-Metrics.Spacing.s)
        }
    }
}

extension View {
    func beingRewritten(_ isOn: Bool) -> some View { modifier(BeingRewritten(isOn: isOn)) }
}

/// A drafted message's words, sweeping in as they land.
struct DraftWords: View {
    let text: Text
    let reveal: DraftReveal

    var body: some View {
        SweptText(text, from: reveal.start).contentTransition(.identity).opacity(reveal == .waiting ? 0 : 1)
            .font(.body15)
    }
}

/// One outgoing chat draft column, shared by every surface (chat, request card, matter, notification): trailing-aligned
/// on the owner's side with the chat's own run rhythm (`Metrics.Spacing.optical`), and an optional muted note right
/// above the outgoing bubbles.
struct OutgoingDraftStack<Content: View>: View {
    var note: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.optical) {
            if let note {
                Text(note)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(.bottom, Metrics.Spacing.xs)
            }
            content
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// Run-edge corners for each outgoing bubble in a multi-part draft (files + text bubbles), matching a chat run.
struct DraftRunLayout: Equatable, Sendable {
    let total: Int
    let continuesRun: Bool

    init(total: Int, continuesRun: Bool) {
        self.total = max(total, 0)
        self.continuesRun = continuesRun
    }

    func isFirst(at position: Int) -> Bool { position == 0 && !continuesRun }
    func isLast(at position: Int) -> Bool { position >= total - 1 }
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
