import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Single phone-first update stage shared by Inbox and Settings (`SettingsPath.updates`).
/// Reuses existing navigation stack (zero modals/banners), remains reachable even when MCP reads fail,
/// and guides single-device, two-device, live progress, restart/disconnect, and truthful recovery states.
struct UpdatesPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(\.openURL) private var openURL
    @State private var expandedNotes = false

    private var updates: HostUpdates { life.hostUpdates }
    private var device: String { updates.deviceLabel }
    private var installedBuild: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    }

    var body: some View {
        SettingsScroll(spacing: Metrics.Spacing.xl) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let eyebrow = stepEyebrow {
                    Text(eyebrow)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }

                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    HStack(spacing: Metrics.Spacing.s) {
                        if showCompleteCheckmark {
                            Glyph(.tick, size: 22).foregroundStyle(Palette.ok)
                        } else if updates.isInProgress || updates.checkingNow {
                            Spinner(size: .small)
                        }
                        Text(headline)
                            .font(.title2)
                            .fontWeight(.semibold)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text(supportingCopy)
                        .font(.threadBody)
                        .foregroundStyle(updates.needsRecoveryAttention ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }

                progressSection
                releaseNotesSection
                versionMetadataSection
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.s) {
            actionBar
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.s)
        }
        .navigationTitle("Updates")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear {
            updates.markCompletedVisited()
            refreshNow()
        }
    }

    private var stepEyebrow: String? {
        switch updates.coordination {
        case .computerFirst(thenPhone: true, _), .phoneFirst:
            return updates.status?.phase == .updated ? "Step 2 of 2" : "Step 1 of 2"
        default:
            return nil
        }
    }

    private var showCompleteCheckmark: Bool {
        if updates.isInProgress || updates.checkingNow || updates.needsRecoveryAttention { return false }
        if updates.status?.phase == .updated { return true }
        return updates.coordination == .upToDate
            && (updates.status?.phase == .current || updates.phone?.isKnown == true)
    }

    private var headline: String {
        if updates.checkingNow { return "Checking for updates…" }
        if updates.sending { return "Starting the update…" }

        let disconnect = updates.disconnectStage(isPhoneOffline: life.isOutOfReach)
        if updates.isInProgress {
            switch disconnect {
            case .phoneOffline:
                return "Your iPhone is offline"
            case .expectedRestart:
                return "Restarting Life…"
            case .waiting:
                return "Waiting for Life to reconnect…"
            case .takingLonger:
                return "This is taking a little longer"
            case .prolongedSilence:
                return "We haven’t heard from your \(device) yet"
            case .connected:
                break
            }
            if let stage = updates.lastKnownStage {
                switch stage {
                case "preparing": return "Getting ready…"
                case "backingUp": return "Making a safety copy…"
                case "restarting": return "Restarting Life…"
                case "migrating": return "Updating your data…"
                case "verifying": return "Checking everything…"
                default: break
                }
            }
            switch updates.status?.phase {
            case .downloading: return "Downloading Life…"
            case .waiting: return "Finishing up…"
            case .installing: return "Installing Life…"
            case .checking: return "Checking everything…"
            default: return "Updating Life…"
            }
        }

        if updates.needsRecoveryAttention, let status = updates.status {
            switch status.phase {
            case .rolledBack:
                return "Life is back on the previous version"
            case .failed:
                if status.reason == "diskSpace" { return "Not enough space on your \(device)" }
                if status.reason == "download" { return "The download stopped" }
                return "The update couldn’t finish"
            case .manual:
                if status.dataState == "backupVerified" { return "The update paused" }
                return "Life paused to protect your data"
            default:
                break
            }
        }

        if updates.phoneHandoffUnfinished(installedBuild: installedBuild) {
            return "The update hasn’t finished yet"
        }

        if updates.status?.phase == .updated {
            if updates.phone?.advice != nil { return "Your \(device) is updated" }
            return "Life is updated"
        }

        switch updates.coordination {
        case .phoneFirst:
            return updates.phone?.advice == .updatePhone
                ? "Update this iPhone to reconnect Life"
                : "First, update this iPhone"
        case .phoneOnly:
            return updates.phone?.advice == .updatePhone
                ? "Update this iPhone to reconnect Life"
                : "Update Life on this iPhone"
        case .computerFirst(thenPhone: true, _):
            return updates.phone?.advice == .updateComputer
                ? "Update your \(device) to reconnect Life"
                : "First, update your \(device)"
        case .computerFirst(thenPhone: false, _), .computerOnly:
            if updates.phone?.advice == .updateComputer {
                return "Update your \(device) to reconnect Life"
            }
            return "Update Life on your \(device)?"
        case .checking:
            return "Checking which update you need…"
        case .upToDate:
            return "Life is up to date"
        }
    }

    private var supportingCopy: String {
        if updates.checkingNow { return "Checking this iPhone and your \(device)." }
        if updates.sending { return "Waiting for your \(device) to confirm." }

        let disconnect = updates.disconnectStage(isPhoneOffline: life.isOutOfReach)
        if updates.isInProgress {
            switch disconnect {
            case .phoneOffline:
                return "We’ll check again when your iPhone reconnects."
            case .expectedRestart:
                return "A short break in the connection is expected."
            case .waiting(let seconds):
                return "Your \(device) is restarting (\(seconds)s)."
            case .takingLonger:
                return "The update may still be running on your \(device)."
            case .prolongedSilence:
                return "We can’t reach your \(device) right now. The update may still be running."
            case .connected:
                break
            }
            if let stage = updates.lastKnownStage {
                switch stage {
                case "preparing": return "Checking that your \(device) has everything it needs."
                case "backingUp": return "Life is saving a copy of your data before updating it."
                case "restarting": return "A short break in the connection is expected."
                case "migrating": return "Your safety copy is ready. This may take a little longer."
                case "verifying": return "Life is back. We’re making sure everything works."
                default: break
                }
            }
            switch updates.status?.phase {
            case .downloading: return "You can leave this screen. Life will keep updating on your \(device)."
            case .waiting: return "Life is finishing its current work before restarting."
            case .installing: return "Your \(device) will reconnect when Life restarts."
            case .checking: return "Life is back. We’re making sure everything works."
            default: return "You can leave this screen. Life will keep updating on your \(device)."
            }
        }

        if updates.needsRecoveryAttention, let status = updates.status {
            if status.reason == "diskSpace", let bytes = status.requiredBytes {
                let gb = max(1, Int(ceil(Double(bytes) / 1_000_000_000.0)))
                return "Your \(device) needs \(gb) GB more space. Free up some space, then try again."
            }
            if status.reason == "permission" {
                return status.platform == .windows
                    ? "Open Life from the Windows system tray and approve the update."
                    : "Open Life in your Mac’s menu bar and approve the update."
            }
            switch status.dataState {
            case "restored", "untouched", "verified":
                return "Your data is safe."
            case "backupVerified":
                return "Your safety copy is ready."
            default:
                return status.phase == .manual
                    ? "Open Life on your \(device) to continue."
                    : "Nothing on your \(device) was lost. Check Life on your \(device) or try again."
            }
        }

        if updates.phoneHandoffUnfinished(installedBuild: installedBuild) {
            return "If you don’t see Update, it may still be reaching your iPhone."
        }

        if updates.status?.phase == .updated {
            if updates.phone?.advice != nil {
                return "Now update Life on this iPhone. Choose Life in TestFlight, then tap Update."
            }
            if let version = updates.status?.current {
                return "Your \(device) is running Life \(version)."
            }
            return "Life is up to date on both devices."
        }

        switch updates.coordination {
        case .phoneFirst, .phoneOnly:
            return "Choose Life in TestFlight, then tap Update. Open Life again when it finishes."
        case .computerFirst(thenPhone: true, reconnectNote: true):
            return "First, update your \(device). Then update this iPhone to reconnect."
        case .computerFirst(thenPhone: true, reconnectNote: false):
            return "Life will restart briefly on your \(device), then we’ll update this iPhone."
        case .computerFirst(thenPhone: false, _), .computerOnly:
            if updates.status?.phase == .desktop {
                return updates.status?.platform == .windows
                    ? "Open Life from the Windows system tray to install this update."
                    : "Open Life in your Mac’s menu bar to install this update."
            }
            return "Life will restart briefly. You can leave this screen."
        case .checking:
            return "Checking this iPhone and your \(device)."
        case .upToDate:
            return "Your iPhone and \(device) work together."
        }
    }

    @ViewBuilder private var progressSection: some View {
        if updates.isInProgress, let progress = updates.lastKnownProgress {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let fraction = progress.fraction {
                    ProgressView(value: fraction, total: 1)
                    Text("\(Int((fraction * 100).rounded()))% downloaded")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                } else if progress.unit == .steps {
                    if let total = progress.total {
                        Text("Step \(progress.completed) of \(total)")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    } else {
                        Text("Step \(progress.completed)")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }
                }
            }
        }
    }

    @ViewBuilder private var releaseNotesSection: some View {
        if let status = updates.status, let notes = status.notes, !notes.isEmpty,
            status.target != nil, !updates.isInProgress
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("What’s new")
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                let summary = notes.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                let preview = summary.count > 160 ? String(summary.prefix(160)) + "…" : summary
                Text(verbatim: expandedNotes ? String(notes.prefix(2000)) : preview)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .textSelection(.enabled)
                if summary.count > 160 {
                    ActionPill(title: expandedNotes ? "Show less" : "Show more", isFilled: false) {
                        expandedNotes.toggle()
                    }
                }
            }
        }
    }

    private var versionMetadataSection: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let version = updates.lastVersion {
                Text("\(device) version \(version)")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            if let build = installedBuild {
                Text("iPhone build \(build)")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            if let pilot = updates.phone?.pilotBuild {
                Text("Available iPhone build \(pilot)")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
        }
        .padding(.top, Metrics.Spacing.l)
    }

    @ViewBuilder private var actionBar: some View {
        if let paired = life.pairedLife, let exchange = life.hostExchange {
            VStack(spacing: Metrics.Spacing.s) {
                if updates.isInProgress {
                    if case .takingLonger = updates.disconnectStage(isPhoneOffline: life.isOutOfReach) {
                        ActionPill(title: "Check again", isFilled: false) { refreshNow() }
                    } else if case .prolongedSilence = updates.disconnectStage(isPhoneOffline: life.isOutOfReach) {
                        ActionPill(title: "Check again", isFilled: false) { refreshNow() }
                    }
                } else if updates.needsRecoveryAttention, let status = updates.status {
                    if status.supports("retry"), status.recoveryOffer != nil {
                        ActionPill(title: "Try again") {
                            Task { await updates.choose(.retry, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(life.isOutOfReach)
                    } else {
                        ActionPill(title: "Check again") { refreshNow() }
                    }
                    if status.supports("skip"), status.recoveryOffer != nil {
                        ActionPill(title: "Skip this version", isFilled: false) {
                            Task { await updates.choose(.skip, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(life.isOutOfReach)
                    }
                } else if updates.coordination == .phoneFirst || updates.coordination == .phoneOnly
                    || (updates.status?.phase == .updated && updates.phone?.advice != nil)
                {
                    if let url = URL(string: "itms-beta://") {
                        ActionPill(title: "Open TestFlight") {
                            updates.markPhoneHandoffOpened(expectedBuild: updates.phone?.pilotBuild)
                            openURL(url)
                        }
                    }
                    ActionPill(title: "Check again", isFilled: false) { refreshNow() }
                } else if updates.canChoose, let status = updates.status {
                    let buttonTitle =
                        updates.coordination == .computerOnly ? "Update" : "Update \(device)"
                    ActionPill(title: buttonTitle) {
                        Task { await updates.choose(.update, status: status, for: paired, exchange: exchange) }
                    }
                    .disabled(life.isOutOfReach)
                    if status.deferred != true {
                        ActionPill(title: UICopy.later, isFilled: false) {
                            Task { await updates.choose(.later, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(life.isOutOfReach)
                    }
                } else {
                    ActionPill(title: "Check for updates", isFilled: false) { refreshNow() }
                        .disabled(updates.checkingNow || life.isOutOfReach)
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    private func refreshNow() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.checkNow(for: paired, exchange: exchange) }
    }
}
