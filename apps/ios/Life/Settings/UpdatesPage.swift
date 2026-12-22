import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import StoreKit
import SwiftUI
import UIKit

/// Single phone-first update stage shared by Inbox and Settings (`SettingsPath.updates`).
/// Reuses existing navigation stack (zero modals/banners), remains reachable even when MCP reads fail,
/// and guides single-device, two-device, live progress, restart/disconnect, and truthful recovery states.
struct UpdatesPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expandedNotes = false
    @State private var distributionChannel: DistributionChannel = .unknown

    private enum DistributionChannel {
        case appStore
        case testFlight
        case unknown
    }

    private var updates: HostUpdates { life.hostUpdates }
    private var device: String { updates.deviceLabel }
    private var isPhoneOffline: Bool { !life.hasPath }
    private var installedBuild: String? {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    }

    /// Distribution channel verified exclusively from StoreKit 2 `AppTransaction.shared` `.verified`.
    /// Unverified transactions and unknown channels never guess a store or redirect to an unverified URL.
    private var phoneStoreTitle: String? {
        distributionChannel == .testFlight ? "Open TestFlight" : nil
    }

    private var phoneStoreURL: URL? {
        distributionChannel == .testFlight ? URL(string: "itms-beta://") : nil
    }

    private var phoneStoreInstruction: String {
        switch distributionChannel {
        case .testFlight:
            "Choose Life in TestFlight, then tap Update. Open Life again when it finishes."
        case .appStore:
            "Open the App Store, find Life, and tap Update. Open Life again when it finishes."
        case .unknown:
            "Open TestFlight or the App Store to update Life, then open Life again when it finishes."
        }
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
                        } else if (updates.isInProgress && updates.currentStep == nil) || updates.checkingNow {
                            Spinner(size: .small)
                        }
                        Text(headline)
                            .font(.profileName)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Text(supportingCopy)
                        .font(.threadBody)
                        .foregroundStyle(updates.needsRecoveryAttention && !isDataSafe ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }

                progressSection
                computerStepsSection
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
        }
        .task(id: life.pairedLife) { await followWhileOpen() }
        .task {
            await detectDistributionChannel()
        }
        .onChange(of: headline) { _, next in
            UIAccessibility.post(notification: .announcement, argument: next)
        }
    }

    private func isProgressRelevant(_ progress: HostUpdate.Progress) -> Bool {
        guard let phase = updates.status?.phase else { return true }
        switch progress.unit {
        case .bytes: return phase == .downloading
        case .steps: return phase == .checking
        }
    }

    private func detectDistributionChannel() async {
        guard let result = try? await AppTransaction.shared else { return }
        if case .verified(let tx) = result {
            distributionChannel = (tx.environment == .sandbox) ? .testFlight : .appStore
        }
    }

    private var stepEyebrow: String? {
        if updates.isTwoDeviceStepTwo { return "Step 2 of 2" }
        switch updates.coordination {
        case .computerFirst(thenPhone: true, _), .phoneFirst:
            return "Step 1 of 2"
        default:
            return nil
        }
    }

    private var showCompleteCheckmark: Bool {
        if updates.isInProgress || updates.checkingNow || updates.needsRecoveryAttention { return false }
        if updates.status?.phase == .updated && !updates.needsPhoneUpdate { return true }
        return updates.isConfirmedUpToDate
    }

    private var headline: String {
        if updates.checkingNow { return "Checking for updates…" }
        if updates.sending { return "Starting the update…" }

        let disconnect = updates.disconnectStage(isPhoneOffline: isPhoneOffline)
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
            // Prioritize concrete phase for downloading/waiting/installing; consult stage only inside checking or fallback.
            switch updates.status?.phase {
            case .downloading: return "Downloading Life…"
            case .waiting:
                if updates.isWaitingForClickOnMac { return "Finish on your computer" }
                return updates.status?.stage == "preparing" ? "Getting ready…" : "Finishing up…"
            case .installing: return "Installing Life…"
            case .checking:
                switch updates.lastKnownStage {
                case "preparing": return "Getting ready…"
                case "backingUp": return "Making a safety copy…"
                case "restarting": return "Restarting Life…"
                case "migrating": return "Updating your data…"
                case "verifying": return "Checking everything…"
                default: return "Checking everything…"
                }
            default:
                return "Updating Life…"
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
            if updates.needsPhoneUpdate { return "Your \(device) is updated" }
            if updates.phone?.advice == .updateComputer { return "Update your \(device) to reconnect Life" }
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
            if let target = updates.status?.target { return "Life \(target) is ready" }
            return "Update Life on your \(device)?"
        case .checking:
            return "Checking which update you need…"
        case .upToDate:
            if updates.manualCheckState == .unconfirmed { return "Couldn’t confirm right now" }
            return updates.isConfirmedUpToDate ? "Life is up to date" : "Updates on your \(device)"
        }
    }

    /// Good news about his data is never drawn as an alarm; the headline already says what went wrong.
    private var isDataSafe: Bool {
        guard let status = updates.status, status.reason == nil else { return false }
        return ["restored", "untouched", "verified", "backupVerified"].contains(status.dataState)
    }

    private var supportingCopy: String {
        if updates.checkingNow { return "Checking this iPhone and your \(device)." }
        if updates.sending { return "Waiting for your \(device) to confirm." }

        let disconnect = updates.disconnectStage(isPhoneOffline: isPhoneOffline)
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
            switch updates.status?.phase {
            case .downloading: return "You can leave this screen. Life will keep updating on your \(device)."
            case .waiting:
                if updates.isWaitingForClickOnMac {
                    return "Life is downloaded. Choose Install and Relaunch to continue."
                }
                return "Life is finishing its current work before restarting."
            case .installing: return "Your \(device) will reconnect when Life restarts."
            case .checking:
                switch updates.lastKnownStage {
                case "preparing": return "Checking that your \(device) has everything it needs."
                case "backingUp": return "Life is saving a copy of your data before updating it."
                case "restarting": return "A short break in the connection is expected."
                case "migrating": return "Your safety copy is ready. This may take a little longer."
                case "verifying": return "Life is back. We’re making sure everything works."
                default: return "Life is back. We’re making sure everything works."
                }
            default:
                return "You can leave this screen. Life will keep updating on your \(device)."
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
                    : "Open Life from the menu bar on your computer and approve the update."
            }
            switch status.dataState {
            case "restored", "untouched", "verified":
                return "Your data is safe. Your \(device) is running Life \(status.current). You can try again there."
            case "backupVerified":
                return "Your safety copy is ready."
            default:
                return "Open Life on your \(device) to check what happened and continue."
            }
        }

        if updates.phoneHandoffUnfinished(installedBuild: installedBuild) {
            return "If you don’t see Update, it may still be reaching your iPhone."
        }

        if updates.status?.phase == .updated {
            if updates.needsPhoneUpdate {
                return "Now update Life on this iPhone. \(phoneStoreInstruction)"
            }
            if updates.phone?.advice == .updateComputer {
                return "Open Life on your \(device) to finish updating."
            }
            if let version = updates.status?.current {
                return "Your \(device) is running Life \(version)."
            }
            return "Life is up to date on both devices."
        }

        switch updates.coordination {
        case .phoneFirst, .phoneOnly:
            return phoneStoreInstruction
        case .computerFirst(thenPhone: true, reconnectNote: true):
            return "First, update your \(device). Then update this iPhone to reconnect."
        case .computerFirst(thenPhone: true, reconnectNote: false):
            return "Life will restart briefly on your \(device), then we’ll update this iPhone."
        case .computerFirst(thenPhone: false, _), .computerOnly:
            if updates.isAcceptedOnComputerOnly {
                return "Install this one from your \(device). You can follow it here."
            }
            return "Life will restart briefly. You can leave this screen."
        case .checking:
            return "Checking this iPhone and your \(device)."
        case .upToDate:
            if updates.manualCheckState == .unconfirmed {
                return "Life on your \(device) didn’t finish checking yet. Try again in a moment."
            }
            if updates.isConfirmedUpToDate {
                return "Your iPhone and \(device) work together."
            }
            return "Check for updates in Life on your \(device)."
        }
    }

    /// Where the update is: every step in order, and a bar only when the computer said how much there is to do.
    @ViewBuilder private var progressSection: some View {
        if let current = updates.currentStep {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let progress = updates.lastKnownProgress, isProgressRelevant(progress),
                    let fraction = progress.fraction
                {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        ProgressView(value: fraction)
                            .tint(Palette.fg)
                            .animation(reduceMotion ? nil : .linear(duration: 0.4), value: fraction)
                        Text(progressWords(progress, fraction: fraction))
                            .font(.line)
                            .monospacedDigit()
                            .foregroundStyle(Palette.muted)
                    }
                    .accessibilityElement(children: .combine)
                }
                CheckLines(
                    lines: CheckLine.lines(
                        "update", HostUpdates.Step.allCases.map(stepWords), passed: current.rawValue, failedAt: nil,
                        isRunning: !updates.isWaitingForClickOnMac))
            }
        }
    }

    private func progressWords(_ progress: HostUpdate.Progress, fraction: Double) -> String {
        switch progress.unit {
        case .bytes: "\(Int((fraction * 100).rounded()))% downloaded"
        case .steps: "\(progress.completed) of \(progress.total ?? progress.completed) data updates done"
        }
    }

    private func stepWords(_ step: HostUpdates.Step) -> String {
        switch step {
        case .download: "Download"
        case .install: "Install and restart"
        case .data: "Safety copy and data update"
        case .check: "Final check"
        }
    }

    /// The exact clicks, while an update can only be accepted on the computer.
    @ViewBuilder private var computerStepsSection: some View {
        if updates.isAcceptedOnComputerOnly {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ForEach(Array(computerSteps.enumerated()), id: \.offset) { index, words in
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                        Text("\(index + 1)")
                            .font(.monoTime)
                            .foregroundStyle(Palette.muted)
                            .frame(width: Metrics.pie, alignment: .center)
                        Text(words)
                            .font(.body15)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var computerSteps: [String] {
        updates.status?.platform == .windows
            ? [
                "Click Life in the Windows system tray.", "Choose the update and approve it.",
                "Leave your PC on while Life restarts.",
            ]
            : [
                "Click Life’s L in the menu bar.", "Choose Update available… or Check for Updates…",
                "Install the update, then choose Install and Relaunch.",
            ]
    }

    @ViewBuilder private var releaseNotesSection: some View {
        if let status = updates.status, let notes = status.notes, !notes.isEmpty,
            status.target != nil, !updates.isInProgress, !updates.needsRecoveryAttention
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
            // Mid-update the version is about to change; the steps say where it is.
            if !updates.isInProgress, let version = updates.lastVersion {
                Text("\(updates.status?.platform == .windows ? "PC" : "Computer") version \(version)")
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
                    let stage = updates.disconnectStage(isPhoneOffline: isPhoneOffline)
                    if case .takingLonger = stage {
                        ActionPill(title: "Check again", isFilled: false) { passiveRefresh() }
                            .disabled(isPhoneOffline)
                    } else if case .prolongedSilence = stage {
                        ActionPill(title: "Check again", isFilled: false) { passiveRefresh() }
                            .disabled(isPhoneOffline)
                    }
                } else if updates.needsRecoveryAttention, let status = updates.status {
                    if status.supports("retry"), status.recoveryOffer != nil {
                        ActionPill(title: "Try again") {
                            Task { await updates.choose(.retry, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                    } else {
                        ActionPill(title: "Check again") { passiveRefresh() }
                            .disabled(isPhoneOffline)
                    }
                    if status.supports("skip"), status.recoveryOffer != nil {
                        ActionPill(title: "Skip this version", isFilled: false) {
                            Task { await updates.choose(.skip, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                    }
                } else if updates.coordination == .phoneFirst || updates.coordination == .phoneOnly
                    || updates.isTwoDeviceStepTwo
                {
                    if let title = phoneStoreTitle, let url = phoneStoreURL {
                        ActionPill(title: title) {
                            updates.markPhoneHandoffOpened(expectedBuild: updates.phone?.pilotBuild)
                            openURL(url)
                        }
                    }
                    ActionPill(title: "Check again", isFilled: phoneStoreURL == nil) { passiveRefresh() }
                        .disabled(isPhoneOffline)
                } else if updates.canChoose, let status = updates.status {
                    let buttonTitle =
                        updates.coordination == .computerOnly
                        ? "Update"
                        : (updates.status?.platform == .windows ? "Update PC" : "Update your computer")
                    ActionPill(title: buttonTitle) {
                        Task { await updates.choose(.update, status: status, for: paired, exchange: exchange) }
                    }
                    .disabled(isPhoneOffline)
                    if status.deferred != true {
                        ActionPill(title: UICopy.later, isFilled: false) {
                            Task { await updates.choose(.later, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                    }
                } else {
                    ActionPill(title: "Check for updates", isFilled: false) { explicitCheck() }
                        .disabled(updates.checkingNow || isPhoneOffline)
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    /// While he looks at this page it follows the computer closely: an install accepted there starts without the phone.
    private func followWhileOpen() async {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        while !Task.isCancelled {
            await updates.refreshNow(for: paired, exchange: exchange)
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    private func passiveRefresh() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.refreshNow(for: paired, exchange: exchange) }
    }

    private func explicitCheck() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.checkNow(for: paired, exchange: exchange) }
    }
}
