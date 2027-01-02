import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

extension UpdatesPage {
    /// Unified device versions and update switches (Pick #5: device pictures stay visible during an update).
    @ViewBuilder var devicesAndSwitchesSection: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            UpdateDevicePair(
                computerVersion: updates.lastVersion,
                computerState: updates.isInProgress
                    ? "Updating…"
                    : updates.isConfirmedUpToDate
                        ? "Up to date"
                        : updates.needsRecoveryAttention
                            ? nil : updates.status?.target.map { "\($0) ready" },
                phoneVersion: friendlyPhoneVersion,
                phoneState: updates.needsPhoneUpdate
                    ? (updates.phone?.pilotBuild.map { "\($0) ready" } ?? "Update available")
                    : (updates.isConfirmedUpToDate ? "Up to date" : nil))
            if let sat = updates.status?.satellite {
                SatelliteUpdateRow(satellite: sat)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                if let checks = settings.value?.setting("updateChecks") {
                    SettingsLiveSwitch(setting: checks, title: "Check for Life updates")
                    if checks.value.isOn, let downloads = settings.value?.setting("updateDownloads") {
                        SettingsLiveSwitch(
                            setting: downloads, detail: "Your computer gets them ready. You choose when to install.")
                    }
                }
                if let programs = settings.value?.setting("agentService.autoUpdateProviders") {
                    SettingsLiveSwitch(setting: programs, title: "Update agent programs")
                }
            }
        }
        .padding(.top, Metrics.Spacing.m)
    }

    @ViewBuilder var actionBar: some View {
        if let paired = life.pairedLife, let exchange = life.hostExchange {
            VStack(spacing: Metrics.Spacing.s) {
                if updates.isInProgress {
                    if isWaitingOverFiveMinutes, updates.canCancel, let status = updates.status {
                        ActionPill(title: "Not now", isFilled: false) {
                            Task { await updates.choose(.cancel, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                    } else if updates.isSilentTenMinutes() {
                        ActionPill(title: "Check again", isFilled: false) { passiveRefresh() }
                            .disabled(isPhoneOffline)
                    }
                } else if updates.needsRecoveryAttention, let status = updates.status {
                    if !updates.isPuttingOff {
                        if updates.canRecover, status.supports("retry") {
                            ActionPill(title: "Try again") {
                                life.reportUiFailure("updates", action: "retry")
                                Task { await updates.choose(.retry, status: status, for: paired, exchange: exchange) }
                            }
                            .onAppear { life.reportUiFailure("updates", action: "shown") }
                            .disabled(isPhoneOffline)
                        } else {
                            ActionPill(title: "Check for updates") { explicitCheck() }
                                .disabled(updates.checkingNow || isPhoneOffline)
                        }
                        if updates.canRecover, status.supports("skip") {
                            ActionPill(title: "Skip this version", isFilled: false) {
                                Task { await updates.choose(.skip, status: status, for: paired, exchange: exchange) }
                            }
                            .disabled(isPhoneOffline)
                        }
                    }
                } else {
                    let showPhone =
                        updates.coordination == .phoneFirst || updates.coordination == .phoneOnly
                        || updates.isTwoDeviceStepTwo
                    if showPhone, let title = phoneStoreTitle, let url = phoneStoreURL {
                        ActionPill(title: title) {
                            updates.markPhoneHandoffOpened(expectedBuild: updates.phone?.pilotBuild)
                            openURL(url)
                        }
                    }
                    if updates.canChoose, let status = updates.status {
                        let buttonTitle =
                            updates.coordination == .computerOnly ? "Update" : "Update computer"
                        ActionPill(title: buttonTitle, isFilled: !showPhone || phoneStoreURL == nil) {
                            Task { await updates.choose(.update, status: status, for: paired, exchange: exchange) }
                        }
                        .disabled(isPhoneOffline)
                        if !showPhone, status.deferred != true {
                            ActionPill(title: UICopy.later, isFilled: false) {
                                Task { await updates.choose(.later, status: status, for: paired, exchange: exchange) }
                            }
                            .disabled(isPhoneOffline)
                        }
                    } else {
                        ActionPill(
                            title: "Check for updates",
                            isFilled: false
                        ) { explicitCheck() }
                        .disabled(updates.checkingNow || updates.isSettling || isPhoneOffline)
                    }
                }
            }
            .frame(maxWidth: .infinity)
        }
    }

    func followWhileOpen() async {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        while !Task.isCancelled {
            await updates.refreshNow(for: paired, exchange: exchange)
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
        }
    }

    func passiveRefresh() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.refreshNow(for: paired, exchange: exchange) }
    }

    func explicitCheck() {
        guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
        Task { await updates.checkNow(for: paired, exchange: exchange) }
    }
}
