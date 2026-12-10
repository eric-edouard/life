import LifeAppWire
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
        HStack(alignment: .top, spacing: Brand.Spacing.s14) {
            RoundedRectangle(cornerRadius: Brand.Radius.s6)
                .fill(ticked ? Brand.fg : Brand.tint)
                .frame(width: Brand.Size.s20, height: Brand.Size.s20)
                .overlay {
                    if ticked {
                        Text("✓").font(Brand.sans(Brand.FontSize.s12, Brand.Weight.s650)).foregroundStyle(Brand.on)
                    }
                }
                .padding(.top, Brand.Spacing.s8)
            Integration.icon(integration.icon, size: Brand.Size.s32)
            VStack(alignment: .leading, spacing: Brand.Spacing.s3) {
                Text(integration.name).font(Brand.sans(Brand.TextSize.title, Brand.Weight.s650))
                if let value = integration.value {
                    Text("“\(value.ask)” ").font(Brand.sans(Brand.TextSize.line))
                        + Text(value.answer).font(Brand.sans(Brand.TextSize.line)).foregroundColor(Brand.muted)
                }
                if let told = why ?? (integration.state == .broken ? integration.why : nil) {
                    HStack(alignment: .top, spacing: Brand.Spacing.s10) {
                        Text(told).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                        if integration.needsFullDiskAccess {
                            Chip(words: "Open System Settings", small: true) { fix?() }
                        }
                    }
                } else {
                    PrivacyLine(integration.privacy)
                }
            }
            Spacer(minLength: Brand.Size.s0)
            state.padding(.top, Brand.Spacing.s6)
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
            case .waitingOnUser: Text("In System Settings").foregroundStyle(Brand.ai)
            default: Text("")
            }
        }
        .font(Brand.sans(Brand.TextSize.line, Brand.Weight.s650))
        .frame(minHeight: Brand.Size.s22)
    }
}
