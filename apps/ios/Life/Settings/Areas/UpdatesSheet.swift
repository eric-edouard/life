import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Updates at a glance: each device's version, the one thing to do about it, and the two switches. An update under way,
/// one that failed and what to do on the computer are `UpdatesPage`'s, one tap away.
struct UpdatesSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.openURL) private var openURL
    @State private var channel = UpdatesPage.DistributionChannel.unknown

    private var updates: HostUpdates { hostUpdates }

    var body: some View {
        let computer = computer
        let phone = phone
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            UpdateFacts(computer: computer, phone: phone, follow: follow, updatePhone: updatePhone)
            if let checks = settings.value?.setting("updateChecks") {
                SettingsLiveSwitch(setting: checks, title: "Check for Life updates")
            }
            if let programs = settings.value?.setting("agentService.autoUpdateProviders") {
                SettingsLiveSwitch(setting: programs, title: "Update agent programs")
            }
            SettingsRowButton(title: "Details", detail: "What’s new, check for updates", open: follow)
        }
        .sheetScroll { SheetHeader(title: "Updates", close: close) }
        .fittedSheet()
        .task { channel = await UpdatesPage.DistributionChannel.read() }
        .task(id: life.pairedLife) {
            guard let paired = life.pairedLife, let exchange = life.hostExchange else { return }
            await updates.refreshNow(for: paired, exchange: exchange)
        }
    }

    private var computer: UpdateFacts.Device {
        let version = updates.lastVersion.map { "Version \($0)" } ?? "Version unknown"
        if updates.isInProgress {
            return .init(detail: updates.trailingSettingsSummary, key: "Follow")
        }
        if updates.needsRecoveryAttention {
            return .init(detail: updates.trailingSettingsSummary, isFlagged: true, key: "Review")
        }
        if updates.hasComputerUpdateAvailable || updates.phone?.advice == .updateComputer {
            let ready = updates.status?.target.map { "\($0) is ready" } ?? "Update available"
            return .init(detail: "\(version). \(ready)", key: "See update")
        }
        return .init(detail: updates.isConfirmedUpToDate ? "\(version), up to date" : version)
    }

    private var phone: UpdateFacts.Device {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        let version = build.map { "Build \($0)" } ?? "Version unknown"
        guard updates.needsPhoneUpdate else {
            return .init(detail: updates.isConfirmedUpToDate ? "\(version), up to date" : version)
        }
        let ready = updates.phone?.pilotBuild.map { "\($0) is ready" } ?? "Update available"
        // Updating the phone first would leave it unable to talk to the computer.
        if updates.coordination == .computerFirst || updates.isInProgress {
            return .init(detail: "\(version). \(ready), after your \(updates.deviceLabel)")
        }
        return .init(detail: "\(version). \(ready)", key: channel == .testFlight ? "Open TestFlight" : "See how")
    }

    private func follow() {
        close()
        door.openSettings(.updates)
    }

    private func updatePhone() {
        guard channel == .testFlight, let url = URL(string: "itms-beta://") else {
            follow()
            return
        }
        updates.markPhoneHandoffOpened(expectedBuild: updates.phone?.pilotBuild)
        openURL(url)
    }
}

private struct UpdateFacts: View {
    struct Device {
        let detail: String
        var isFlagged = false
        /// What its key says it does; nil when there is nothing to do.
        var key: String?
    }

    let computer: Device
    let phone: Device
    let follow: () -> Void
    let updatePhone: () -> Void

    var body: some View {
        SettingsFactRow(title: "Computer", detail: computer.detail, isFlagged: computer.isFlagged) {
            if let key = computer.key { GlassKey(title: key, action: follow) }
        }
        SettingsFactRow(title: "Phone", detail: phone.detail) {
            if let key = phone.key { GlassKey(title: key, action: updatePhone) }
        }
    }
}

#if DEBUG
    #Preview("Updates: calm, both ready, under way, failed, unknown") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                UpdateFacts(
                    computer: .init(detail: "Version 4.18, up to date"),
                    phone: .init(detail: "Build 20260101.0900, up to date"), follow: { /* made up */  },
                    updatePhone: { /* made up */  })
                UpdateFacts(
                    computer: .init(detail: "Version 4.17. 4.18 is ready", key: "See update"),
                    phone: .init(detail: "Build 20260101.0900. 20260102.0900 is ready, after your PC"),
                    follow: { /* made up */  },
                    updatePhone: { /* made up */  })
                UpdateFacts(
                    computer: .init(detail: "Updating…", key: "Follow"),
                    phone: .init(detail: "Build 20260101.0900. Update available", key: "Open TestFlight"),
                    follow: { /* made up */  },
                    updatePhone: { /* made up */  })
                UpdateFacts(
                    computer: .init(detail: "Needs attention", isFlagged: true, key: "Review"),
                    phone: .init(detail: "Version unknown"), follow: { /* made up */  },
                    updatePhone: { /* made up */  })
            }
            .padding(.horizontal, Metrics.gutter)
        }
        .background(Palette.sheet)
    }
#endif
