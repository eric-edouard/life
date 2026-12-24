import LifeWire
import LifeUI
import SwiftUI

/// A chat a message can go into, on the Forward sheet: its face, name and network.
struct ForwardRow: View {
    let faces: [ChatFace]
    let network: String
    let name: String

    var body: some View {
        HStack(spacing: Metrics.Spacing.m) {
            face
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(name).font(.rowTitle).foregroundStyle(Palette.fg).accessibleLineLimit()
                Text(NetworkName.name(network)).font(.line).foregroundStyle(Palette.muted)
            }
            Spacer(minLength: Metrics.Spacing.zero)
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
                (faces.first ?? ChatFace(name: name, kind: nil)).drawn(size: size)
            }
        }
        .frame(width: size, height: size)
        // The list rows' face, ring and offset, so it reads as the chat it is.
        .overlay(alignment: .bottomTrailing) {
            NetworkMark(network: network, size: Metrics.Chat.badge)
                .padding(Metrics.Spacing.optical).background(Palette.bg, in: .circle)
                .offset(x: Metrics.Spacing.xs, y: Metrics.Spacing.optical)
        }
    }
}
