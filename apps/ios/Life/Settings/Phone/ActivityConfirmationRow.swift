import ActivityKit
import LifeOnboarding
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// A one-time scan for an already paired direct phone. No link is opened and pairing is untouched.
struct ActivityConfirmationRow: View {
    private enum Step { case row, instructions, scanning, confirm, working, expired, failed, ready }

    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(\.scenePhase) private var scenePhase
    @State private var offer: ActivityOffer?
    @State private var code: ActivityConfirmation?
    @State private var step = Step.row
    /// His switch in iOS Settings: off, a scan would change nothing.
    @State private var areActivitiesOn = true
    @State private var refusal: String?
    @State private var camera = ScannerCamera()

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            if let offer {
                if step == .row, !areActivitiesOn {
                    SettingsRowButton(
                        title: "Lock Screen updates",
                        detail: "Live Activities are off for Life in \(DestinationCopy.settings).", isFlagged: true,
                        id: "connection.activity", open: { openAppSettings() })
                } else if step == .row {
                    SettingsRowButton(
                        title: "Lock Screen updates",
                        detail: "Scan once so your computer can privately update your Lock Screen.",
                        id: "connection.activity", open: { step = .instructions })
                } else {
                    VStack(spacing: Metrics.Spacing.m) {
                        panel(offer)
                        if step != .ready && step != .working {
                            Button(PhoneCopy.cancel) { reset() }.buttonStyle(.pill(.quiet))
                            // Under the buttons, so none moves when it comes.
                            SettingsFailure(text: refusal ?? camera.refusal)
                        }
                    }
                    .padding(.vertical, Metrics.Spacing.m)
                }
            }
        }
        .animation(Motion.standard, value: step)
        .task(id: reachability.pairedLife) { await observeAvailability() }
        .onChange(of: scenePhase) { refreshWhenActive() }
        .resumesScan(camera, start: startScanning)
        .onChange(of: step) { camera.leave() }
    }

    private func observeAvailability() async {
        reset()
        offer = nil
        await checkEligibility()
        for await enabled in ActivityAuthorizationInfo().activityEnablementUpdates {
            guard !Task.isCancelled else { return }
            areActivitiesOn = enabled
            if !enabled { reset() }
            if step == .row { await checkEligibility() }
        }
    }

    private func refreshWhenActive() {
        guard scenePhase == .active, step == .row else { return }
        Task { await checkEligibility() }
    }

    private func checkEligibility() async {
        areActivitiesOn = ActivityAuthorizationInfo().areActivitiesEnabled
        guard let paired = reachability.pairedLife else { return }
        let current: ActivityOffer?
        do {
            current = try await actions.readActivityOffer()
        } catch {
            // An unverified phone must not be offered a scan.
            current = nil
        }
        guard !Task.isCancelled, paired == reachability.pairedLife, step == .row else { return }
        offer = current
    }

    private func reset() {
        code = nil
        refusal = nil
        step = .row
    }

    @ViewBuilder private func panel(_ offer: ActivityOffer) -> some View {
        switch step {
        case .row: EmptyView()
        case .instructions, .expired:
            SettingsGroupTitle(title: step == .expired ? "Code expired" : "Lock Screen updates")
            SettingsAside(
                text:
                    "On your computer, click the L in the taskbar, then Pair an app, then Lock Screen updates. Click Show code."
            )
            Button {
                camera.tap(start: startScanning)
            } label: {
                camera.label(step == .expired ? "Scan again" : "Scan")
            }
            .buttonStyle(.pill(.filled))
        case .scanning:
            InlineQRPreview(
                isActive: true,
                onCode: { raw in
                    do {
                        code = try offer.scan(raw)
                        refusal = nil
                        step = .confirm
                    } catch ActivityScanError.wrongPhone {
                        refusal = "This code is for another iPhone. On your PC, choose Other iPhone."
                    } catch {
                        refusal = "Scan the Lock Screen updates code on your computer."
                    }
                },
                accepts: { raw in
                    do {
                        _ = try offer.scan(raw)
                        return true
                    } catch {
                        return false
                    }
                }
            )
            .aspectRatio(1, contentMode: .fit)
            .clipShape(.rect(cornerRadius: Metrics.Radius.sheet, style: .continuous))
        case .confirm:
            SettingsGroupTitle(title: "Turn on Lock Screen updates?")
            SettingsAside(text: "Continue only if this code is on your own computer.")
            Button("Turn on") { step = .working }.buttonStyle(.pill(.filled))
        case .working:
            Button("Turning on…") {}.buttonStyle(.pill(.filled, isBusy: true))
                .task {
                    guard let code, ActivityAuthorizationInfo().areActivitiesEnabled else { return }
                    do {
                        try await actions.confirmActivity(code)
                        guard !Task.isCancelled else { return }
                        step = .ready
                    } catch MCPError.gone {
                        if !Task.isCancelled { step = .expired }
                    } catch {
                        if !Task.isCancelled { step = .failed }
                    }
                }
        case .failed:
            SettingsGroupTitle(title: "Couldn’t confirm")
            Button(PhoneCopy.tryAgain) { step = .working }.buttonStyle(.pill(.filled))
            Button {
                camera.tap(start: startScanning)
            } label: {
                camera.label("Scan again")
            }
            .buttonStyle(.pill(.quiet))
        case .ready:
            SettingsGroupTitle(title: "iPhone confirmed")
            SettingsAside(text: "Your pairing hasn’t changed.")
            Button(GlanceCopy.done) {
                reset()
                self.offer = nil
            }.buttonStyle(.pill(.filled))
        }
    }

    private func startScanning() {
        guard [.instructions, .expired, .failed].contains(step) else { return }
        (code, refusal) = (nil, nil)
        step = .scanning
    }
}
