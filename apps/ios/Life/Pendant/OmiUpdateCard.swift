import Capture
import CaptureTypes
import LifeUI
import PendantProtocol
import SwiftUI

/// An Omi's firmware update, where it is offered: first setup's step before the first sync, the Pendant screen's
/// firmware-too-old state, and its quiet row. Draws itself from capture; nothing when there is nothing to offer.
struct OmiUpdateSection: View {
    /// Pairing (first setup, the pair sheet): shown only while the update holds pairing or runs, or when the
    /// firmware gate let go of it; first setup's step offers "Not now" (`OmiFirmwareUpdater.skipAtSetup`).
    var isPairing = false
    /// The Pendant screen of a paired Omi that syncs: the offer waits behind a quiet row.
    var startsFolded = false

    @Environment(CaptureStore.self) private var capture
    @State private var isUnfolded = false

    private var isShown: Bool {
        let update = capture.omiUpdate
        guard isPairing, !update.holdsPairing, update.state == .idle else { return true }
        if case .busyElsewhere = capture.status.connection { return true }
        return false
    }

    var body: some View {
        let update = capture.omiUpdate
        if isShown, let shown = OmiUpdateCard.Shown(update: update, status: capture.status) {
            if startsFolded, !isUnfolded, shown.state == .idle, shown.offer == .update {
                OmiUpdateRow(from: shown.from, to: shown.to) { Motion.animate(Motion.standard) { isUnfolded = true } }
            } else {
                OmiUpdateCard(
                    shown: shown, start: { update.start(capture.status, peripheral: capture.knownPeripheral) },
                    tryAgain: {
                        update.reset()
                        update.start(capture.status, peripheral: capture.knownPeripheral)
                    },
                    checkAgain: { update.checkAgain() },
                    notNow: update.isSetupStep ? { update.skipAtSetup() } : nil)
            }
        }
    }
}

/// The quiet row: an update is there, never a nag.
struct OmiUpdateRow: View {
    let from: String?
    let to: String
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: Metrics.Spacing.s) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Update your Omi").font(.bodyStrong).foregroundStyle(Palette.fg)
                    Text(from.map { "Firmware \($0) to \(to)" } ?? "Firmware \(to) is ready")
                        .font(.line).foregroundStyle(Palette.muted)
                }
                Spacer(minLength: 0)
                RowValue()
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .box()
        .accessibilityIdentifier("pendant.omiUpdate.row")
    }
}

/// The update itself: why, its one action, then real progress, and an honest end.
struct OmiUpdateCard: View {
    /// What it draws, apart from the stores so previews and the catalog can show every state.
    struct Shown: Equatable {
        var state: OmiUpdateState
        var offer: OmiFirmwareUpdater.Offer
        /// The version it runs (before the update), as numbers.
        var from: String?
        var to: String
        var battery: Int?
        var isCharging = false
        /// Whether the Omi is currently on a live `.ready` link (only then can placing it on its charger unlock start).
        var isConnected = false
        /// After a failed upload or a first restart on the old firmware (`OmiFirmwareUpdater.canTryAgain`).
        var canTryAgain = true

        init(
            state: OmiUpdateState, offer: OmiFirmwareUpdater.Offer = .update, from: String?, to: String = "3.0.26",
            battery: Int? = 80, isCharging: Bool = false, isConnected: Bool = false, canTryAgain: Bool = true
        ) {
            self.state = state
            self.canTryAgain = canTryAgain
            self.offer = offer
            self.from = from
            self.to = to
            self.battery = battery
            self.isCharging = isCharging
            self.isConnected = isConnected
        }

        /// While it runs or ended this launch, its own state; else what this Omi is offered, if anything.
        init?(update: OmiFirmwareUpdater, status: CaptureStatus) {
            guard let to = update.imageVersion else { return nil }
            let from = update.from ?? OmiFirmwareUpdate.versionWords(status.firmwareRevision)
            let (battery, isCharging) = status.omiUpdatePower()
            let isConnected = if case .ready = status.connection { true } else { false }
            if update.state != .idle {
                var offer = OmiFirmwareUpdater.Offer.update
                // Its second restart on the old firmware: can't be used, or quiet and syncing as before.
                if case .notInstalled = update.state, !update.canTryAgain {
                    guard let after = update.offer(for: status) else { return nil }
                    offer = after
                }
                self.init(
                    state: update.state, offer: offer, from: from, to: to, battery: battery, isCharging: isCharging,
                    isConnected: isConnected, canTryAgain: update.canTryAgain)
            } else if let offer = update.offer(for: status) {
                self.init(
                    state: .idle, offer: offer, from: from, to: to, battery: battery, isCharging: isCharging,
                    isConnected: isConnected)
            } else {
                return nil
            }
        }

        var hasPower: Bool { OmiFirmwareUpdate.hasPowerToStart(battery: battery, isCharging: isCharging) }
        /// No battery read and not on its charger: Check again reads it; nothing starts without it.
        var isBatteryUnread: Bool { battery == nil && !isCharging }
        /// Update now or Try again is its action.
        var mayStart: Bool {
            switch state {
            case .idle: true
            case .uploadFailed, .notInstalled: canTryAgain
            case .uploading, .restarting, .installed, .unreachable: false
            }
        }
    }

    let shown: Shown
    var start: () -> Void = { /* preview */  }
    var tryAgain: () -> Void = { /* preview */  }
    var checkAgain: () -> Void = { /* preview */  }
    /// First setup only: go on without it.
    var notNow: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            Text(title).font(.rowTitle).foregroundStyle(titleColour)
                .accessibilityIdentifier("pendant.omiUpdate.title")
            progress
            ForEach(lines, id: \.self) { line in
                Text(line).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            if let warning {
                Text(warning).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
            actions
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tile)
        .motion(Motion.standard, value: shown.state)
    }

    // MARK: Words

    private var title: String {
        if shown.offer == .unsupported { return "Life can’t use this Omi" }
        switch shown.state {
        case .idle: return "Update your Omi"
        case .uploading, .restarting: return "Updating your Omi"
        case .installed: return "Updated to \(shown.to)"
        case .notInstalled: return "The update didn’t install"
        case .uploadFailed: return "The update stopped"
        case .unreachable: return "Your Omi hasn’t come back yet"
        }
    }

    private var titleColour: Color { shown.state == .installed ? Palette.ok : Palette.fg }

    private var lines: [String] {
        let from = shown.from ?? "its version"
        if shown.offer == .unsupported {
            if case .notInstalled = shown.state { return ["This Omi can’t take the update, so Life can’t use it."] }
            return ["It runs firmware \(from). Life can’t use or update this Omi’s firmware."]
        }
        switch shown.state {
        case .idle:
            var lines = ["Firmware \(from) to \(shown.to), so Life can save what it records. About a minute."]
            if OmiFirmwareUpdate.losesEarlierRecordings(shown.from) {
                lines.append("What it recorded before Life can’t be kept after the update.")
            }
            return lines
        case .uploading: return ["Keep it close and don’t turn it off. About a minute."]
        case .restarting: return ["Your Omi installs it and restarts. Keep it close and don’t turn it off."]
        case .installed: return []
        case .notInstalled(let revision):
            return [
                "Your Omi restarted on \(OmiFirmwareUpdate.versionWords(revision) ?? revision) and works as before."
            ]
        case .uploadFailed(let timedOut):
            let why = timedOut ? "It stopped answering." : "The connection dropped."
            return ["\(why) Your Omi still runs \(from), unchanged. Keep it close and try again."]
        case .unreachable: return ["It may still be installing. Keep it close and don’t turn it off, then check again."]
        }
    }

    /// Too little battery to start: Omi's own floor.
    private var warning: String? {
        guard shown.offer == .update, !shown.hasPower else { return nil }
        switch shown.state {
        case .idle, .uploadFailed, .notInstalled:
            if shown.isBatteryUnread { return "Couldn’t read its battery. Keep it close, then check again." }
            let level = shown.battery.map { "Its battery is at \($0)%. " } ?? ""
            return level
                + (shown.isConnected
                    ? "Charge it to \(OmiFirmwareUpdate.minimumBattery)% or put it on its charger first."
                    : "Charge it to \(OmiFirmwareUpdate.minimumBattery)%, then check again.")
        default: return nil
        }
    }

    // MARK: Progress and actions

    @ViewBuilder private var progress: some View {
        switch shown.state {
        case .uploading(let sent, let total):
            let fraction = total > 0 ? min(1, Double(sent) / Double(total)) : 0
            HStack(spacing: Metrics.Spacing.m) {
                ProgressView(value: fraction).tint(Palette.fg)
                Text(fraction.formatted(.percent.precision(.fractionLength(0))))
                    .font(.line).monospacedDigit().foregroundStyle(Palette.muted)
                    .contentTransition(.numericText())
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("pendant.omiUpdate.progress")
        case .restarting:
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small)
                Text("Installing").font(.line).foregroundStyle(Palette.muted)
            }
        default: EmptyView()
        }
    }

    @ViewBuilder private var actions: some View {
        if shown.offer == .update, !shown.hasPower, shown.mayStart {
            VStack(spacing: Metrics.Spacing.s) {
                Button("Check again", action: checkAgain).buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("pendant.omiUpdate.checkAgain")
                if let notNow, shown.state == .idle {
                    Button("Not now", action: notNow).buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("pendant.omiUpdate.notNow")
                }
            }
        } else if shown.offer == .update {
            switch shown.state {
            case .idle:
                VStack(spacing: Metrics.Spacing.s) {
                    Button("Update now", action: start).buttonStyle(.pill(.filled)).disabled(!shown.hasPower)
                        .accessibilityIdentifier("pendant.omiUpdate.start")
                    if let notNow {
                        Button("Not now", action: notNow).buttonStyle(.pill(.quiet))
                            .accessibilityIdentifier("pendant.omiUpdate.notNow")
                    }
                }
            case .uploadFailed, .notInstalled:
                VStack(spacing: Metrics.Spacing.s) {
                    if shown.canTryAgain {
                        Button("Try again", action: tryAgain).buttonStyle(.pill(.filled)).disabled(!shown.hasPower)
                            .accessibilityIdentifier("pendant.omiUpdate.tryAgain")
                    }
                    if let notNow {
                        Button("Not now", action: notNow).buttonStyle(.pill(.quiet))
                            .accessibilityIdentifier("pendant.omiUpdate.notNow")
                    }
                }
            case .unreachable:
                Button("Check again", action: checkAgain).buttonStyle(.pill(.quiet))
                    .accessibilityIdentifier("pendant.omiUpdate.checkAgain")
            case .uploading, .restarting, .installed: EmptyView()
            }
        }
    }
}

#if DEBUG
    /// Every state of the update over made-up versions, for previews and screenshots: `-omiUpdateStates` on launch.
    struct OmiUpdateStates: View {
        static var isSelected: Bool { CommandLine.arguments.contains("-omiUpdateStates") }

        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.l) {
                    OmiUpdateCard(shown: .init(state: .idle, from: "3.0.19"), notNow: { /* skip */  })
                    OmiUpdateCard(shown: .init(state: .idle, from: "3.0.19", battery: 12), notNow: { /* skip */  })
                    OmiUpdateCard(shown: .init(state: .idle, from: "3.0.19", battery: nil), notNow: { /* skip */  })
                    OmiUpdateCard(shown: .init(state: .uploading(sent: 113_000, total: 269_100), from: "3.0.19"))
                    OmiUpdateCard(shown: .init(state: .restarting, from: "3.0.19"))
                    OmiUpdateCard(shown: .init(state: .installed, from: "3.0.19"))
                    OmiUpdateCard(shown: .init(state: .notInstalled(revision: "3.0.19"), from: "3.0.19"))
                    OmiUpdateCard(shown: .init(state: .uploadFailed(timedOut: false), from: "3.0.19"))
                    OmiUpdateCard(shown: .init(state: .unreachable, from: "3.0.19"))
                    OmiUpdateCard(
                        shown: .init(
                            state: .notInstalled(revision: "3.0.19"), offer: .unsupported, from: "3.0.19",
                            canTryAgain: false))
                    OmiUpdateCard(shown: .init(state: .idle, offer: .unsupported, from: "3.0.5"))
                    OmiUpdateRow(from: "3.0.24", to: "3.0.26") { /* unfold */  }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.sheet)
        }
    }

    #Preview("Omi update, every state") { OmiUpdateStates() }
#endif
