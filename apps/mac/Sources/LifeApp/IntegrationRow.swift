import LifeAppWire
import SwiftUI

/// One integration's row: its state as a dot, its name, under it why it waits or what it is reading, and any direct Mac fix.
struct IntegrationRow: View {
    let integration: Integration
    var onSignIn: (() -> Void)?
    var onOpenFDA: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: Brand.Spacing.s10) {
            // A dot, not a word: what needs him is the flag's colour (the design's `.d`).
            Circle().fill(dot).frame(width: Brand.Size.s8, height: Brand.Size.s8).padding(.top, Brand.Spacing.s6)
            VStack(alignment: .leading, spacing: Brand.Spacing.s4) {
                Text(integration.name)
                if let line {
                    Text(line)
                        .font(Brand.sans(Brand.FontSize.s12))
                        .foregroundStyle(integration.state == .broken ? Brand.flag : Brand.muted)
                }
                if let onSignIn {
                    Chip(words: "Sign back in", small: true, act: onSignIn)
                } else if let onOpenFDA {
                    Chip(words: "Open System Settings", small: true, act: onOpenFDA)
                }
            }
            Spacer(minLength: Brand.Size.s0)
        }
        .menuRow()
    }

    private var dot: Color {
        switch integration.state {
        case .connecting: Brand.ai
        case .broken, .waitingOnUser: Brand.flag
        default: Brand.faint
        }
    }

    /// Under the name: what keeps it from working, else what it is reading; nothing while it simply works.
    private var line: String? {
        if let why = integration.why { return why }
        return integration.state == .connecting ? integration.backfill : nil
    }
}
