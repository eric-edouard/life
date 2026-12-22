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
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let updates = life.hostUpdates
        if !inSettings, let paired = life.pairedLife, let exchange = life.hostExchange, updates.showsInInbox {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Button {
                    door.open(.settingsPage(.updates))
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

                if case .computerOnly = updates.coordination, updates.canChoose, let status = updates.status {
                    HStack(spacing: Metrics.Spacing.s) {
                        ActionPill(title: "Update") {
                            Task {
                                await updates.choose(.update, status: status, for: paired, exchange: exchange)
                            }
                        }
                        if status.deferred != true {
                            ActionPill(title: UICopy.later, isFilled: false) {
                                Task {
                                    await updates.choose(.later, status: status, for: paired, exchange: exchange)
                                }
                            }
                        }
                    }
                    .disabled(life.isOutOfReach)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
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
            case "backingUp": return "Making a safety copy on your \(device)"
            case "migrating":
                if let p = updates.lastKnownProgress, p.unit == .steps, let total = p.total {
                    return "Updating your data, step \(p.completed) of \(total)"
                }
                return "Updating your data on your \(device)"
            case "verifying": return "Checking everything on your \(device)"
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
        case .computerFirst(thenPhone: true, _), .phoneFirst:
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
