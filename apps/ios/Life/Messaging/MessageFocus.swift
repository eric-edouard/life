import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A long-pressed message (owner's rulings, 9 and 23 Dec): the page and its composer blur and dim, the bubble lifts in place, one
/// reaction bar floats just above it, and the glass menu sits just under it: when it was sent, then the acts he uses most as tiles, the rest as
/// rows, in the system menus' own type. The three rise together when the bubble sits too low for the menu, which is
/// never cut: past the screen's room it scrolls. A tap anywhere else, or VoiceOver's escape, puts it back.
struct MessageFocus: View {
    let message: FocusedMessage
    let close: () -> Void
    @State private var isLifted = false
    @State private var menuHeight: CGFloat = 0

    init(_ message: FocusedMessage, close: @escaping () -> Void) {
        (self.message, self.close) = (message, close)
    }

    private var corner: UnitPoint { message.isMine ? .topTrailing : .topLeading }

    var body: some View {
        GeometryReader { space in
            let frame = message.frame
            let gap = Metrics.Spacing.s
            // The reaction bar's room over the bubble, clear of the chat's head.
            let minTop: CGFloat = Metrics.tapTarget + 2 * Metrics.Spacing.xs + 2 * gap
            // A tall bubble (a photo, a long text) lifts scaled down so the menu keeps its room; a menu taller than what
            // is left even then (large type, the keyboard up) scrolls.
            let room = space.size.height - minTop - 2 * gap
            let menuShown = min(menuHeight, max(room - min(frame.height, 2 * Metrics.tapTarget), 0))
            let fit = isLifted ? min(1, max(room - menuShown, 0) / max(frame.height, 1)) : 1
            let shown = frame.height * fit
            // Under the bubble where it fits; else bubble and menu rise together, never above `minTop`.
            let top = max(min(frame.minY, space.size.height - gap - menuShown - shown - gap), minTop)
            // The bubble where it was, the menu under it on its side, as wide as the wider of the two.
            let width = max(frame.width, Metrics.Chat.focusMenu)
            ZStack(alignment: .topLeading) {
                PageVeil(close: close)
                VStack(alignment: message.isMine ? .trailing : .leading, spacing: gap) {
                    // One view whatever the message is made of, so the bar over it is never drawn once per part.
                    VStack(spacing: Metrics.Spacing.zero) { message.bubble }
                        .frame(width: frame.width, height: frame.height)
                        .scaleEffect(fit, anchor: corner)
                        .frame(width: frame.width, height: shown, alignment: .top)
                        .allowsHitTesting(false)  // a drawing of it: its links, swipe and press stay on the page's
                        .overlay(alignment: message.isMine ? .topTrailing : .topLeading) {
                            message.bar.fixedSize().alignmentGuide(.top) { $0[.bottom] + gap }
                        }
                    if isLifted {
                        menu.frame(height: menuShown > 0 ? menuShown : nil)
                            .transition(.scale(0.4, anchor: corner).combined(with: .opacity))
                    }
                }
                .frame(width: width, alignment: message.isMine ? .trailing : .leading)
                .offset(x: message.isMine ? frame.maxX - width : frame.minX, y: isLifted ? top : frame.minY)
            }
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
        .haptic(.impact(weight: .medium), trigger: isLifted) { _, lifted in lifted }
        .onAppear { Motion.animate(Motion.rise) { isLifted = true } }
    }

    private var menu: some View {
        // Two tiles or more: one alone would be a banner, so it is a row like the rest.
        let tiles = message.acts.filter(\.isTile)
        let hasTiles = tiles.count > 1
        return ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(message.when).font(.line).monospacedDigit().foregroundStyle(Palette.muted)
                    .padding(.horizontal, Metrics.Spacing.l)
                    .padding(.top, Metrics.Spacing.xs).padding(.bottom, Metrics.Spacing.s)
                if hasTiles {
                    HStack(spacing: Metrics.Spacing.xs) { ForEach(tiles) { tile($0) } }
                        .padding(.horizontal, Metrics.Spacing.s)
                        .padding(.bottom, Metrics.Spacing.xs)
                }
                ForEach(message.acts.filter { !hasTiles || !$0.isTile }) { row($0) }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: {
                menuHeight = $0
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .scrollIndicators(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .frame(width: Metrics.Chat.focusMenu)
        .clipShape(.rect(cornerRadius: Metrics.Radius.pill))
        .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.pill))
    }

    private func press(_ act: MessageFocusAct) {
        // The act first: a confirmation it opens shows at once, not after the menu's closing animation.
        act.run()
        close()
    }

    private func tile(_ act: MessageFocusAct) -> some View {
        Button {
            press(act)
        } label: {
            VStack(spacing: Metrics.Spacing.xs) {
                if let mark = act.mark { Glyph(mark, size: 20) }
                Text(act.title).font(.heading).accessibleLineLimit().minimumScaleFactor(0.8)
            }
            .foregroundStyle(Palette.fg)
            .padding(.vertical, Metrics.Spacing.s)
            .frame(maxWidth: .infinity)
            .background(
                Palette.fg.opacity(Metrics.Opacity.well), in: .rect(cornerRadius: Metrics.Radius.block)
            )
            .contentShape(.rect)
        }
        .menuKey(isEnabled: act.isEnabled)
    }

    private func row(_ act: MessageFocusAct) -> some View {
        Button {
            press(act)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Group { if let mark = act.mark { Glyph(mark, size: 20) } }
                    .frame(width: Metrics.Spacing.xl)
                Text(act.title).font(.threadBody)
                Spacer(minLength: 0)
            }
            .foregroundStyle(act.isDestructive ? Palette.flag : Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .menuKey(isEnabled: act.isEnabled)
    }
}

extension View {
    /// A key of the lifted message's menu, off while its act can't go.
    fileprivate func menuKey(isEnabled: Bool) -> some View {
        buttonStyle(.plain).disabled(!isEnabled).opacity(isEnabled ? 1 : Metrics.Opacity.dim)
    }
}
