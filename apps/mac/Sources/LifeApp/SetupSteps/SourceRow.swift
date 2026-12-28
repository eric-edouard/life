import LifeAppWire
import LifeWire
import SwiftUI

/// A source's row (the design's `.irow`): its tick, its app's icon, its name, the ask it answers, its privacy line or its
/// why, and where it stands.
struct SourceRow: View {
    let integration: Integration
    /// Whether he ticked it: a row that is on shows ticked, and one that is off takes his tap.
    let ticked: Bool
    /// Why it failed when Life tried it here, which beats what the list said before.
    var why: String?
    let act: () -> Void
    var fix: (() -> Void)?

    var body: some View {
        HStack(alignment: .top, spacing: Brand.Spacing.content) {
            RoundedRectangle(cornerRadius: Brand.Radius.small)
                .fill(ticked ? Brand.fg : Brand.tint)
                .frame(width: Brand.Size.sourceCheckbox, height: Brand.Size.sourceCheckbox)
                .overlay {
                    if ticked {
                        Text("✓").font(Brand.sans(Brand.FontSize.caption, Brand.Weight.bold)).foregroundStyle(Brand.on)
                    }
                }
                .padding(.top, Brand.Spacing.s)
            Integration.icon(integration.icon, size: Brand.Size.integrationIcon)
            VStack(alignment: .leading, spacing: Brand.Spacing.tight) {
                Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.bold))
                if let value = integration.value {
                    Text("“\(value.ask)” ").font(Brand.sans(Brand.TextSize.line))
                        + Text(value.answer).font(Brand.sans(Brand.TextSize.line)).foregroundColor(Brand.muted)
                }
                if let told = why
                    ?? ((integration.state == .broken
                        || (integration.id == "google" && integration.state == .waitingOnUser))
                        ? integration.why : nil)
                {
                    HStack(alignment: .top, spacing: Brand.Spacing.row) {
                        Text(told).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                        if integration.requiresFullDiskAccess {
                            Chip(words: "Open Permissions", small: true) { fix?() }
                        }
                    }
                } else {
                    PrivacyLine(integration.privacy)
                }
            }
            Spacer(minLength: Brand.Size.none)
            state.padding(.top, Brand.Spacing.compact)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: act)
    }

    /// Where it stands: ticked while it works, the flag when it broke, the spinner while it connects, and the wait in blue
    /// while macOS or his phone holds it.
    @ViewBuilder private var state: some View {
        Group {
            switch integration.state {
            case .working: Text("✓").foregroundStyle(Brand.ok)
            case .broken: Text("!").foregroundStyle(Brand.flag)
            case .connecting: Spinner()
            case .waitingOnUser:
                Text(integration.id == "google" ? "Waiting" : "In System Settings").foregroundStyle(Brand.ai)
            default: Text("")
            }
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.bold))
        .frame(minHeight: Brand.Size.stepRow)
    }
}
