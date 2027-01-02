import AppKit
import LifeAppWire
import LifeWire
import SwiftUI

/// One integration's row: its state as a dot, its name, under it why it waits or what it is reading, and any direct Mac fix.
struct IntegrationRow: View {
    let integration: Integration
    var onSignIn: (() -> Void)?
    var openSetup: (() -> Void)?
    let openDiskAccess: () -> Void
    var showInFinder: () -> Void = {
        NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
    }
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
            Button {
                expanded.toggle()
            } label: {
                HStack(alignment: .top, spacing: Brand.Spacing.row) {
                    ZStack(alignment: .topTrailing) {
                        Integration.icon(integration.icon, size: Brand.Size.compactIntegrationIcon)
                        if let badgeColor {
                            Circle()
                                .fill(badgeColor)
                                .frame(width: Brand.Size.flagDot, height: Brand.Size.flagDot)
                        }
                    }
                    .padding(.top, Brand.Spacing.optical)
                    VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                        Text(integration.menuTitle)
                        Text(integration.menuStatus)
                            .font(Brand.sans(Brand.FontSize.caption))
                            .foregroundStyle(integration.state == .broken ? Brand.flag : Brand.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        if integration.menuOpensDiskAccess {
                            if expanded {
                                Text(
                                    "Switch Life on in Full Disk Access. If Life isn’t listed, click + or drag Life from Finder, then choose Quit & Reopen."
                                )
                                .font(Brand.sans(Brand.FontSize.caption))
                                .foregroundStyle(Brand.muted)
                                .fixedSize(horizontal: false, vertical: true)
                            }
                        } else if expanded {
                            Text(integration.menuHelp)
                                .font(Brand.sans(Brand.FontSize.caption))
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: Brand.Size.none)
                    Image(systemName: expanded ? "chevron.up" : "chevron.down")
                        .foregroundStyle(Brand.muted)
                }
                .menuRow()
            }
            .buttonStyle(.plain)
            if integration.menuOpensDiskAccess {
                VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                    Chip(words: "Open Full Disk Access", small: true, act: openDiskAccess)
                    Chip(words: "Show Life in Finder", small: true, act: showInFinder)
                }
                .padding(.horizontal, Brand.Spacing.row)
            }
            if let openSetup {
                Chip(words: "Open setup", small: true, act: openSetup)
                    .padding(.horizontal, Brand.Spacing.row)
            }
            if let onSignIn {
                Chip(words: "Sign back in", small: true, act: onSignIn)
                    .padding(.horizontal, Brand.Spacing.row)
            }
        }
    }

    private var badgeColor: Color? {
        switch integration.state {
        case .connecting: Brand.ai
        case .broken, .waitingOnUser: Brand.flag
        default: nil
        }
    }
}
