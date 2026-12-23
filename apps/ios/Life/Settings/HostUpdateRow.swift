import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Compact, text-first Inbox update row. Opens the shared Updates page (`SettingsPath.updates`) on tap;
/// shows an inline Update pill only when a single, fully explained computer update is ready.
struct HostUpdateRow: View {
    let inSettings: Bool
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door
    @State private var zoomScope: UUID = .init()

    var body: some View {
        let updates = hostUpdates
        if !inSettings, life.pairedLife != nil, life.hostExchange != nil, updates.showsInInbox {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Button {
                    door.open(.settingsPage(.updates), zoomFrom: zoomID(zoomScope))
                } label: {
                    HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                            Text(headline(updates))
                                .font(.threadBody)
                                .fontWeight(.semibold)
                                .foregroundStyle(Palette.fg)
                            Text(subtitle(updates))
                                .font(.line)
                                .foregroundStyle(updates.needsRecoveryAttention ? Palette.flag : Palette.muted)
                        }
                        Spacer(minLength: Metrics.Spacing.s)
                        if updates.status?.phase == .updated {
                            Glyph(.tick, size: 16).foregroundStyle(Palette.ok)
                        } else if updates.isInProgress {
                            Spinner(size: .small)
                        } else {
                            RowValue()
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .pageZoomSource(zoomID(zoomScope))

                if case .computerOnly = updates.coordination, updates.canChoose, let status = updates.status {
                    HStack(spacing: Metrics.Spacing.s) {
                        ActionPill(title: "Update") { choose(.update, status: status) }
                        if status.deferred != true {
                            ActionPill(title: UICopy.later, isFilled: false) { choose(.later, status: status) }
                        }
                    }
                    .disabled(!life.hasPath)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func choose(_ action: HostUpdate.Action, status: HostUpdate) {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await hostUpdates.choose(action, status: status, for: paired, exchange: exchange) }
    }

    private func headline(_ updates: HostUpdates) -> String {
        if updates.isInProgress { return "Updating Life" }
        if updates.needsRecoveryAttention { return "Update needs attention" }
        if updates.status?.phase == .updated { return "Life is updated" }
        return "Life is ready to update"
    }

    private func subtitle(_ updates: HostUpdates) -> String {
        let device = updates.deviceLabel
        if updates.isInProgress {
            switch updates.lastKnownStage {
            case "backingUp": return "Backing up your data on your \(device)"
            case "migrating":
                if let p = updates.lastKnownProgress, p.unit == .steps, let total = p.total {
                    return "Updating your data, step \(p.completed) of \(total)"
                }
                return "Updating your data on your \(device)"
            case "verifying": return "Checking the update on your \(device)"
            case "restarting": return "Restarting Life on your \(device)"
            default: return updates.notice ?? "Updating your \(device)"
            }
        }
        if updates.needsRecoveryAttention {
            return "Tap to review your \(device)"
        }
        if updates.status?.phase == .updated {
            if let version = updates.status?.current {
                return "Your \(device) is running Life \(version)"
            }
            return "Your \(device) is up to date"
        }
        switch updates.coordination {
        case .computerFirst, .phoneFirst:
            return "Your \(device) and iPhone"
        case .phoneOnly:
            return "This iPhone"
        case .computerOnly:
            return "Your \(device)"
        default:
            return "Your \(device)"
        }
    }
}
