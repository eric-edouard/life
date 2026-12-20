import LifeAppWire
import LifeWire
import SwiftUI

/// One integration's row: its state as a dot, its name, under it why it waits or what it is reading, and any direct Mac fix.
struct IntegrationRow: View {
    let integration: Integration
    var onSignIn: (() -> Void)?
    let openDiskAccess: () -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            Button {
                if integration.menuOpensDiskAccess { openDiskAccess() } else { expanded.toggle() }
            } label: {
                HStack(alignment: .top, spacing: Brand.Spacing.row) {
                    Circle().fill(dot).frame(width: Brand.Size.statusDot, height: Brand.Size.statusDot)
                        .padding(.top, Brand.Spacing.compact)
                    VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                        Text(integration.name)
                        Text(integration.menuStatus)
                            .font(Brand.sans(Brand.FontSize.caption))
                            .foregroundStyle(integration.state == .broken ? Brand.flag : Brand.muted)
                        if integration.menuOpensDiskAccess {
                            Text("Open System Settings").font(Brand.sans(Brand.FontSize.caption))
                        } else if expanded {
                            Text(integration.menuHelp).font(Brand.sans(Brand.FontSize.caption))
                        }
                    }
                    Spacer(minLength: Brand.Size.none)
                    Image(
                        systemName: integration.menuOpensDiskAccess
                            ? "arrow.up.right" : expanded ? "chevron.up" : "chevron.down"
                    )
                    .foregroundStyle(Brand.muted)
                }
                .menuRow()
            }
            .buttonStyle(.plain)
            if let onSignIn {
                Chip(words: "Sign back in", small: true, act: onSignIn)
                    .padding(.horizontal, Brand.Spacing.row)
            }
        }
    }

    private var dot: Color {
        switch integration.state {
        case .connecting: Brand.ai
        case .broken, .waitingOnUser: Brand.flag
        default: Brand.faint
        }
    }
}
