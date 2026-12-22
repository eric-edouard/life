import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

public struct CopyButton: View {
    let text: String
    let label: String
    @State private var isCopied = false

    public init(text: String, label: String) {
        self.text = text
        self.label = label
    }

    public var body: some View {
        Button {
            UIPasteboard.general.string = text
            isCopied = true
        } label: {
            Glyph(isCopied ? .tick : .copy, size: 18)
                .foregroundStyle(Palette.fg)
                .frame(width: Metrics.disc, height: Metrics.disc)
                .glassEffect(.clear.interactive(), in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.circle)
        }
        .buttonStyle(.plain).accessibilityLabel(isCopied ? GlanceCopy.copied : label)
        .overlay(alignment: .top) {
            if isCopied {
                Text(GlanceCopy.copied).font(.meta).foregroundStyle(Palette.fg)
                    .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.compact)
                    .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
                    .fixedSize()
                    .offset(y: -Metrics.tapTarget + Metrics.Spacing.xs)
                    .transition(.scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                    .accessibilityHidden(true)
            }
        }
        .motion(Motion.react, value: isCopied)
        .haptic(.success, trigger: isCopied) { _, isCopied in isCopied }
        // One clock for the tick: a second copy restarts it, and a cancelled wait clears nothing.
        .task(id: isCopied) { await clearCopied() }
    }

    private func clearCopied() async {
        guard isCopied else { return }
        do {
            try await Task.sleep(for: .seconds(2))
            isCopied = false
        } catch {}

    }
}
