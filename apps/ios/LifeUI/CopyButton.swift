import LifeWire
import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct CopyButton: View {
    let text: String
    let label: String
    let expiresAt: Date?
    let localOnly: Bool
    @State private var isCopied = false

    /// - Parameter expiresAt: when the words leave the clipboard by themselves; nil keeps them.
    public init(text: String, label: String, expiresAt: Date? = nil, localOnly: Bool = false) {
        self.text = text
        self.label = label
        self.expiresAt = expiresAt
        self.localOnly = localOnly
    }

    public var body: some View {
        Button {
            copy()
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

    private func copy() {
        guard let expiresAt else {
            UIPasteboard.general.string = text
            return
        }
        UIPasteboard.general.setItems(
            [[UTType.utf8PlainText.identifier: text]], options: [.expirationDate: expiresAt, .localOnly: localOnly])
    }

    private func clearCopied() async {
        guard isCopied else { return }
        do {
            try await Task.sleep(for: .seconds(2))
            isCopied = false
        } catch {}

    }
}
