import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// One chat in the list (§10.2), read as Messages lays it out: the face with its network's mark (a merged row shows two),
/// then the name over the newest message in two muted lines, always two tall so every row keeps one rhythm (or who is
/// typing, or his draft). The trailing column holds the pin and the time over the unread count (or the marked-unread
/// dot), so the eye runs down one edge for what is new and a pinned row reads pinned whatever its unread. Unread shows
/// three ways, together: the name in semibold, the time and the count in `unread` ink (never `ai`: on the list only his
/// draft is indigo). A muted chat's count is grey and its name carries the muted mark. A mark he tapped that Life
/// refused takes the second line, in `flag`.
struct ChatListRow: View {

    /// One face: a person, or a group's own picture; more: a group's members.
    let faces: [ChatFace]
    /// The row's networks, newest first (a merged row's four marks at most).
    var networks: [String] = []
    let name: String
    /// "08:12", "Tue", "3 Dec".
    let time: String
    /// "Ben: see you at 6", "You: thanks!", "Missed call".
    let preview: String
    /// The mark before the preview when it stands for a file ("Voice message" takes the bubble's wave).
    var previewMark: Glyph.Mark?
    var unread = 0
    /// Marked unread in Life with nothing new: the dot alone.
    var isMarkedUnread = false
    /// "Mai is typing", in place of the preview.
    var typing: String?
    /// His unsent words in this chat.
    var draft: String?
    var isPinned = false
    var isMuted = false
    /// Why the last mark he tapped did not hold ("Not archived: your computer isn't answering").
    var failure: String?
    /// A group's members past the faces Life sent (its `more`).
    var more = 0

    private var isUnread: Bool { unread > 0 || isMarkedUnread }
    /// What new looks like here: `unread` ink, grey on a muted chat (it asks nothing of him).
    private var newColour: Color { isMuted ? Palette.faint : Palette.unread }

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                        Text(name).font(isUnread ? .rowTitle : .titleLight).foregroundStyle(Palette.fg)
                            .accessibleLineLimit()
                        if isMuted {
                            Glyph(.muted, size: Metrics.Chat.badge * 0.8).foregroundStyle(Palette.faint)
                                .accessibilityHidden(true)
                        }
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 0)
                    if isPinned {
                        Glyph(.pinned, size: Metrics.Chat.badge * 0.8).foregroundStyle(Palette.faint)
                            .accessibilityHidden(true)
                    }
                    // Never cut: a long name gives way.
                    Text(time).font(.line).monospacedDigit().lineLimit(1).fixedSize()
                        .foregroundStyle(isUnread ? newColour : Palette.muted)
                }
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    // Two lines' room on every row, whatever fills it.
                    Text(verbatim: " ").font(.body15).lineLimit(2, reservesSpace: true).hidden()
                        .frame(maxWidth: .infinity)
                        .overlay(alignment: .topLeading) { second }
                    marks
                }
                .motion(Motion.standard, value: typing)
            }
        }
        .padding(.vertical, Metrics.Spacing.s + Metrics.Spacing.optical)
        .contentShape(.rect)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityWords)
    }

    private var face: some View {
        let slot = Metrics.Chat.rowFace
        return Group {
            if faces.count > 1 {
                // A group with no picture of its own: two members, one up-left and one down-right, in a person's square.
                let small = slot * 0.6
                // The rest ("+N") on the empty corner opposite the network's mark, on a ring of the page's ground.
                ZStack {
                    faces[0].drawn(size: small)
                        .cutUnder(faces[1].kind, size: small, at: CGSize(width: slot - small, height: slot - small))
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    faces[1].drawn(size: small)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    if rest > 0 {
                        Text("+\(rest)").font(.metaStrong).monospacedDigit().foregroundStyle(Palette.muted)
                            .lineLimit(1).minimumScaleFactor(0.6)
                            .padding(.horizontal, Metrics.Spacing.xs)
                            .frame(minWidth: Metrics.Chat.badge + Metrics.Spacing.xs, minHeight: Metrics.Chat.badge)
                            .pillFill(Palette.tint)
                            .padding(Metrics.Spacing.optical).pillFill(Palette.bg)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing)
                            .offset(x: Metrics.Spacing.xs, y: -Metrics.Spacing.optical)
                    }
                }
            } else if let face = faces.first {
                face.drawn(size: slot)
            } else {
                // A number no one is known by.
                Glyph(.person, size: slot / 2).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Palette.tint, in: .circle)
            }
        }
        .frame(width: slot, height: slot)
        .overlay(alignment: .bottomTrailing) {
            // Each network's mark on a ring of the page's ground, stacked, the newest whole on top (the owner, 23 Dec 2026).
            if !networks.isEmpty {
                HStack(spacing: -Metrics.Chat.badgeOverlap) {
                    ForEach(Array(networks.enumerated()), id: \.element) { place, network in
                        NetworkMark(network: network, size: Metrics.Chat.badge)
                            .padding(Metrics.Spacing.optical).background(Palette.bg, in: .circle)
                            .zIndex(Double(networks.count - place))
                    }
                }
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
            }
        }
    }

    @ViewBuilder private var second: some View {
        if let failure {
            Text(failure).font(.body15).foregroundStyle(Palette.flag).lineLimit(2).appears(Motion.fade)
        } else if let typing {
            HStack(spacing: Metrics.Spacing.s) {
                TypingDots()
                Text(typing).font(.body15).foregroundStyle(Palette.muted).accessibleLineLimit()
            }
            .appears(Motion.fade)
        } else if let draft {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Text(GlanceCopy.draft).font(.metaStrong).foregroundStyle(Palette.ai)
                    .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.optical)
                    .overlay { Capsule().strokeBorder(Palette.ai, style: ChatLook.dashed) }
                Text(draft).font(.body15).foregroundStyle(Palette.ai).lineLimit(2)
            }
            .appears(Motion.fade)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                if let previewMark { Glyph(previewMark, size: Metrics.Chat.badge * 0.85) }
                Text(preview).font(.body15).lineLimit(2)
            }
            .foregroundStyle(Palette.muted)
            .appears(Motion.fade)
        }
    }

    /// The trailing column's foot, under the time: the count, or the dot.
    private var marks: some View {
        Group {
            if unread > 0 {
                Text(unread > 999 ? "999+" : "\(unread)").font(.metaStrong).monospacedDigit()
                    .foregroundStyle(Palette.on)
                    .padding(.horizontal, Metrics.Spacing.xs + Metrics.Spacing.optical)
                    .frame(minWidth: Metrics.countBadge, minHeight: Metrics.countBadge)
                    .pillFill(newColour)
                    .transition(.scale.combined(with: .opacity))
            } else if isMarkedUnread {
                Circle().fill(newColour).frame(width: Metrics.dot + Metrics.Spacing.optical)
                    .frame(height: Metrics.countBadge)
                    .transition(.scale.combined(with: .opacity))
            }
        }
        .padding(.top, Metrics.Spacing.optical)
        .motion(Motion.rise, value: unread)
        .motion(Motion.rise, value: isMarkedUnread)
    }

    /// The members past the two faces drawn.
    private var rest: Int { faces.count > 1 ? faces.count - 2 + more : 0 }

    private var accessibilityWords: String {
        let second = failure ?? typing ?? draft.map { "Draft: \($0)" } ?? preview
        let marks = [
            rest > 0 ? "\(faces.count + more) people" : nil, isPinned ? "Pinned" : nil, isMuted ? "Muted" : nil,
            unread > 0 ? "\(unread) unread" : isMarkedUnread ? "Unread" : nil,
            networks.isEmpty ? nil : networks.map(NetworkName.name).formatted(.list(type: .and)),
        ]
        return ([name, time, second] + marks).compactMap(\.self).joined(separator: ", ")
    }
}
