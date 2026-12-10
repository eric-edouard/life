import LifeAppCore
import LifeAppWire
import SwiftUI

/// Under the iMessage source: "Let Life react, reply and edit in Messages". Accessibility first (its pane opens on this
/// Mac), Automation (Life → Messages, explicitly asked before the live test), then the live test with a check per act.
struct MessagesAutomationTile: View {
    let automation: AutomationCheck
    /// Each act the live test proves, in his words (the setup catalog's).
    let acts: [SetupCatalog.Act]
    let check: () -> Void
    let turnOff: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        Tile {
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Let Life react, reply and edit in Messages").font(Brand.sans(Brand.TextSize.title, 650))
                    Text(
                        "Life uses Messages on this Mac to react, reply, edit and mark read when you tap. Nothing leaves your Mac except what you send."
                    )
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
                    .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 10)
                control.padding(.top, 2)
            }
            outcome
            PrivacyLine("The check sends one message to yourself in Messages, then unsends it.")
        }
        .animation(still ? .easeOut(duration: 0.2) : .smooth(duration: 0.35), value: automation)
    }

    /// A check, its spinner while it runs, a tick once every act passed; and his off while any act is on.
    @ViewBuilder private var control: some View {
        HStack(spacing: 8) {
            checkControl
            if isOn {
                Chip(words: "Turn off", small: true, act: turnOff)
            }
        }
    }

    /// Whether any act is on now: proven on this macOS, or just passed.
    private var isOn: Bool {
        switch automation {
        case .proven(let acts, false): !acts.isEmpty
        case .checked(let proof): proof.contains { $0.why == nil }
        default: false
        }
    }

    @ViewBuilder private var checkControl: some View {
        switch automation {
        case .unread, .checking:
            Spinner()
        case .proven(let acts, _) where acts.count == self.acts.count:
            Text("✓").font(Brand.sans(Brand.TextSize.line, 650)).foregroundStyle(Brand.ok)
        case .checked(let proof) where proof.allSatisfy({ $0.why == nil }):
            Text("✓").font(Brand.sans(Brand.TextSize.line, 650)).foregroundStyle(Brand.ok)
        case .proven(let acts, let isStale):
            Chip(words: isStale || !acts.isEmpty ? "Check again" : "Check now", small: true) { check() }
        case .askedAccessibility, .askedAutomation, .permissions, .checked, .failed:
            Chip(words: "Check again", small: true) { check() }
        }
    }

    /// What the check found, or what waits on him: one line, or a check per act.
    @ViewBuilder private var outcome: some View {
        switch automation {
        case .unread:
            EmptyView()
        case .proven(let acts, false) where acts.isEmpty:
            EmptyView()
        case .proven(_, true):
            Text("macOS changed since the last check. Until you check again, Life only sends texts and files.")
                .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
        case .checking:
            Text("Checking in your chat with yourself. Keep Messages in the background.")
                .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
                .transition(.opacity)
        case .permissions(let accessibility, let automation):
            Text(
                "Accessibility: \(AutomationCheck.statusName(accessibility)) · Automation for Messages: \(AutomationCheck.statusName(automation))"
            )
            .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.muted)
        case .askedAutomation:
            Text("Allow Life to use Messages when asked, or switch it on under Automation, then check again.")
                .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
        case .askedAccessibility:
            Text("System Settings opened beside this window. Switch Life on under Accessibility, then check again.")
                .font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                .transition(.opacity)
        case .failed(let why):
            Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag).transition(.opacity)
        case .proven(let acts, false):
            actRows(self.acts.map { ($0.words, acts.contains($0.id) ? nil : "Not checked yet") })
        case .checked(let proof):
            actRows(
                self.acts.map { act in
                    (act.words, proof.first { $0.act == act.id }.map { $0.why } ?? "Not checked")
                })
        }
    }

    /// A check per act: a tick, or why not in plain words.
    private func actRows(_ rows: [(words: String, why: String?)]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(rows, id: \.words) { row in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(row.why == nil ? "✓" : "·")
                        .font(Brand.sans(Brand.TextSize.line, 650))
                        .foregroundStyle(row.why == nil ? Brand.ok : Brand.muted)
                        .frame(width: 12)
                    Text(row.words).font(Brand.sans(Brand.TextSize.line, 600))
                    if let why = row.why {
                        Text(why).font(Brand.sans(12.5)).foregroundStyle(Brand.muted).lineLimit(2)
                    }
                }
            }
        }
        .transition(.opacity)
    }

}

// Made-up states of the tile, each as he sees it, light and dark: the check running, every act proven, one that did not
// pass, Accessibility asked, and a macOS update since the last check.
#Preview("Messages automation") {
    let states: [AutomationCheck] = [
        .proven([], isStale: false), .checking,
        .proven(["reaction", "reply", "edit", "unsend", "read", "typing"], isStale: false),
        .checked([
            .init(act: "reaction", why: nil), .init(act: "reply", why: nil), .init(act: "edit", why: nil),
            .init(act: "unsend", why: nil), .init(act: "read", why: nil),
            .init(act: "typing", why: "Messages showed no typing"),
        ]),
        .askedAccessibility, .proven(["reaction"], isStale: true),
    ]
    return HStack(alignment: .top, spacing: 0) {
        ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
            ScrollView {
                VStack(spacing: 16) {
                    ForEach(states.indices, id: \.self) { i in
                        MessagesAutomationTile(
                            automation: states[i], acts: SetupCatalog.builtIn.automationActs, check: {}, turnOff: {})
                    }
                }
                .padding(24)
            }
            .frame(width: 560, height: 900)
            .background(Brand.bg)
            .environment(\.colorScheme, scheme)
        }
    }
}
