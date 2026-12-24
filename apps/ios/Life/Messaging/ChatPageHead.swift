import LifeWire
import LifeUI
import SwiftUI

/// Who a chat is with, in the bar's own glass: the face concentric with the capsule's edge, then the name; a tap opens
/// their page (a group's, the chat's info). It is as wide as its name, however short (the owner, 23 Dec 2026); a face or a
/// read never changes that, and only a name shorter than "typing…" widens while they type.
struct ChatPageHead: View {
    let faces: [ChatFace]
    let name: String
    /// "Telegram · 7 people": said by VoiceOver, never drawn.
    let subline: String
    var isTyping = false
    /// Who is typing in a group chat (e.g. ["Camille"] -> "Camille is typing…").
    internal var typingNames: [String] = []
    /// Its networks' own chats in their own apps, the bar's trailing buttons (`ChatPageBar`).
    var opens: [ChatNetworkOpen] = []
    /// A tap opens a person's or an organization's page, not the chat's info.
    var hasPage = false
    var tap: () -> Void = {}
    /// The widest its name runs: what the bar has left (`ChatPageBar`).
    var wordsRoom = firstWords

    private static let height = Metrics.tapTarget
    private static let inset = Metrics.Spacing.xs
    private static let face = height - 2 * inset
    /// The most room its name takes before the bar is measured.
    static let firstWords: CGFloat = 168
    /// What the capsule holds beside its name.
    static let besideWords: CGFloat = height + Metrics.Spacing.s + Metrics.Spacing.content
    private static let typing = "typing…"

    /// An organization's logo is square: the glass takes its corners, out by the gap between them, in place of the bar's
    /// capsule (the owner, 23 Dec 2026).
    var followsLogo: Bool { faces.count == 1 && faces[0].kind == .organization }
    private static let logoCorner = face * Metrics.organizationCorner + inset

    private var typingText: String {
        guard !typingNames.isEmpty else { return Self.typing }
        if typingNames.count == 1 { return "\(typingNames[0]) is typing…" }
        return "\(typingNames.formatted(.list(type: .and))) are typing…"
    }

    var body: some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.s) {
                HeadFace(faces: faces, name: name, size: Self.face)
                words
                    // The bar proposes the item next to no width: it takes its name's own, up to a cap.
                    .frame(maxWidth: wordsRoom, alignment: .leading)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.leading, Self.inset).padding(.trailing, Metrics.Spacing.content)
            .frame(height: Self.height)
            .contentShape(followsLogo ? AnyShape(.rect(cornerRadius: Self.logoCorner)) : AnyShape(.capsule))
        }
        .buttonStyle(.plain)
        .glassEffect(followsLogo ? .regular.interactive() : .identity, in: .rect(cornerRadius: Self.logoCorner))
        // The bar keeps one height, as the system's own titles do: a long press shows the name large.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityShowsLargeContentViewer { Text(name) }
        // One element, read once: "Ben, WhatsApp" (the face would say the name again).
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken)
        .accessibilityAddTraits(.isButton)
        .accessibilityHint(hasPage ? "Opens their page" : "Shows the chat’s details")
    }

    private var spoken: String {
        [name, isTyping ? typingText : subline].filter { !$0.isEmpty }.joined(separator: ", ")
    }

    /// The name, in the middle; it rises to let the typing line in, in the height the capsule always has.
    private var words: some View {
        ZStack(alignment: .leading) {
            Text(name).font(.rowTitle).foregroundStyle(Palette.fg).accessibleLineLimit(1, accessibility: 1)
                // A long name draws a little smaller before it is cut.
                .minimumScaleFactor(0.85)
                .offset(y: isTyping ? -Metrics.Spacing.s : 0)
            if isTyping {
                // The least the line needs.
                Text(Self.typing).font(.meta).hidden()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .overlay(alignment: .leading) {
                        ViewThatFits(in: .horizontal) {
                            Text(typingText)
                            Text(Self.typing)
                        }
                        .font(.meta).foregroundStyle(Palette.ai).accessibleLineLimit(1, accessibility: 1)
                    }
                    .offset(y: Metrics.Spacing.row)
                    .appears(Motion.fade)
            }
        }
        .motion(Motion.standard, value: isTyping)
    }
}

/// The head's one disc whoever the chat is with: a face, a group's first two overlapping in it, or the name's initial
/// until a face is known.
private struct HeadFace: View {
    let faces: [ChatFace]
    let name: String
    let size: CGFloat

    var body: some View {
        ZStack {
            if faces.count > 1 {
                let small = size * 0.64
                let step = size - small
                faces[0].drawn(size: small)
                    .cutUnder(faces[1].kind, size: small, at: CGSize(width: step, height: step))
                    .frame(width: size, height: size, alignment: .topLeading)
                faces[1].drawn(size: small)
                    .frame(width: size, height: size, alignment: .bottomTrailing)
            } else {
                (faces.first ?? ChatFace(name: name, kind: nil)).drawn(size: size)
            }
        }
        .frame(width: size, height: size)
    }
}
