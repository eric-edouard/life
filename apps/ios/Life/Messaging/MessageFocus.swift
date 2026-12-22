import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A long-pressed message (owner's ruling, 9 Dec): the page dims and blurs, the bubble lifts in place, the reaction bar's
/// slot floats just above it (D plugs its `ReactionBar` in), and the glass menu sits just under it with the time as its
/// header, the pair rising together when the bubble sits too low for the menu. A tap anywhere else, or VoiceOver's
/// escape, puts it back.
struct MessageFocus<Bar: View>: View {
    let message: FocusedMessage
    let close: () -> Void
    @ViewBuilder var bar: Bar
    @State private var isLifted = false
    @State private var menuHeight: CGFloat = 0

    init(_ message: FocusedMessage, close: @escaping () -> Void, @ViewBuilder bar: () -> Bar = { EmptyView() }) {
        (self.message, self.close) = (message, close)
        self.bar = bar()
    }

    var body: some View {
        GeometryReader { space in
            let frame = message.frame
            let gap = Metrics.Spacing.s
            // Keep the reaction bar above the bubble clear of the chat header and typing subtitle.
            let minTop: CGFloat = Metrics.tapTarget + 2 * gap
            // A bubble too tall to leave the menu its room (a photo with its words) lifts scaled down to fit, so the
            // menu never runs off the screen's foot.
            let room = space.size.height - menuHeight - minTop - 2 * gap
            let fit = isLifted ? min(1, max(room, 0) / max(frame.height, 1)) : 1
            let shown = frame.height * fit
            // Under the bubble where it fits; else bubble and menu rise together, never above `minTop`.
            let top = max(min(frame.minY, space.size.height - gap - menuHeight - shown - gap), minTop)
            ZStack(alignment: .topLeading) {
                Button(action: close) { Rectangle().fill(.clear).contentShape(.rect) }
                    .buttonStyle(.plain)
                    .background(.ultraThinMaterial.opacity(isLifted ? 1 : 0), ignoresSafeAreaEdges: .all)
                    .background(Palette.bg.opacity(isLifted ? Metrics.Opacity.dim : 0), ignoresSafeAreaEdges: .all)
                    .accessibilityLabel(GlanceCopy.close)
                // The bubble where it was, the menu under it on its side, as wide as the wider of the two.
                let width = max(frame.width, Metrics.Chat.focusMenu)
                GlassEffectContainer {
                    VStack(alignment: message.isMine ? .trailing : .leading, spacing: gap) {
                        message.bubble
                            .frame(width: frame.width, height: frame.height)
                            .scaleEffect(
                                (isLifted ? 1.03 : 1) * fit, anchor: message.isMine ? .topTrailing : .topLeading
                            )
                            .frame(width: frame.width, height: shown, alignment: .top)
                            .shadow(
                                color: .black.opacity(isLifted ? 0.18 : 0), radius: Metrics.Spacing.l,
                                y: Metrics.Spacing.xs
                            )
                            .allowsHitTesting(false)  // a drawing of it: its links, swipe and press stay on the page's
                            .overlay(alignment: message.isMine ? .topTrailing : .topLeading) {
                                bar.alignmentGuide(.top) { $0[.bottom] + gap }
                            }
                        if isLifted {
                            menu.transition(
                                .scale(0.4, anchor: message.isMine ? .topTrailing : .topLeading).combined(
                                    with: .opacity))
                        }
                    }
                    .frame(width: width, alignment: message.isMine ? .trailing : .leading)
                    .offset(
                        x: message.isMine ? frame.maxX - width : frame.minX, y: isLifted ? top : frame.minY)
                }
            }
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
        .haptic(.impact(weight: .medium), trigger: isLifted) { _, lifted in lifted }
        .onAppear { Motion.animate(Motion.rise) { isLifted = true } }
    }

    private var menu: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Text(message.time).font(.meta).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.l).padding(.top, Metrics.Spacing.m)
                .padding(.bottom, Metrics.Spacing.xs)
                .accessibilityAddTraits(.isHeader)
            ForEach(message.acts) { row($0) }
        }
        .padding(.bottom, Metrics.Spacing.s)
        .frame(width: Metrics.Chat.focusMenu)
        .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: {
            menuHeight = $0
        }
    }

    private func row(_ act: MessageFocusAct) -> some View {
        Button {
            // The act first: a confirmation it opens shows at once, not after the menu's closing animation.
            act.run()
            close()
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Group { if let mark = act.mark { Glyph(mark, size: Metrics.Chat.badge * 1.25) } }
                    .frame(width: Metrics.Chat.badge * 1.5)
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(act.title).font(.line)
                    if let subtitle = act.subtitle { Text(subtitle).font(.meta).foregroundStyle(Palette.muted) }
                }
                Spacer(minLength: 0)
            }
            .foregroundStyle(act.isDestructive ? Palette.flag : Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!act.isEnabled)
        .opacity(act.isEnabled ? 1 : Metrics.Opacity.dim)
    }
}
