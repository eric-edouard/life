import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// One answer of Messaging's search (§10.2 "Search results"): a chat named like the words (its face, name and network),
/// or a message holding them, under its chat's face and name with who wrote it, when, and the words around the match,
/// the matched ones in `fg` and strong, the rest muted.
struct ChatSearchRow: View {

    let faces: [ChatFace]
    let network: String
    let name: String
    /// When the message was written ("08:12", "Tue"); nil on a chat.
    var time: String?
    /// "You", a group's writer; nil in a 1:1 or on a chat.
    var sender: String?
    /// The message's words around the match; nil on a chat.
    var snippet: [ChatSnippet.Run]?

    var body: some View {
        HStack(alignment: snippet == nil ? .center : .top, spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).accessibleLineLimit()
                    Spacer(minLength: 0)
                    if let time { Text(time).font(.meta).foregroundStyle(Palette.muted) }
                }
                if let snippet {
                    words(snippet).font(.line).lineLimit(2)
                } else {
                    Text(NetworkName.name(network)).font(.line).foregroundStyle(Palette.muted)
                }
            }
        }
        .padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var face: some View {
        let size = Metrics.Chat.rowFace
        return Group {
            // A group's first two faces, overlapping inside the one face's square.
            if faces.count > 1 {
                StackedFaces(faces: Array(faces.prefix(2)), size: size / 1.76)
            } else {
                Face(name: faces.first?.name ?? name, pictureID: faces.first?.pictureID, size: size)
            }
        }
        .frame(width: size, height: size)
        // The list rows' face, ring and offset, so a result reads as the row it opens.
        .overlay(alignment: .bottomTrailing) {
            NetworkMark(network: network, size: Metrics.Chat.badge)
                .padding(Metrics.Spacing.optical).background(Palette.bg, in: .circle)
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
        }
    }

    /// "Ben: " muted, then the snippet: its matches in `fg` and strong, the rest muted.
    private func words(_ runs: [ChatSnippet.Run]) -> Text {
        var text = AttributedString(sender.map { "\($0): " } ?? "")
        text.foregroundColor = Palette.muted
        for run in runs {
            var part = AttributedString(run.text)
            part.foregroundColor = run.isMatch ? Palette.fg : Palette.muted
            if run.isMatch { part.inlinePresentationIntent = .stronglyEmphasized }
            text += part
        }
        return Text(text)
    }
}
