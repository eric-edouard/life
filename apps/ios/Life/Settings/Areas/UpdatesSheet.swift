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
        let version = updates.lastVersion
        let state = { (words: String?, isFlagged: Bool, key: String?) in
            UpdateFacts.Device(version: version, state: words, isFlagged: isFlagged, key: key)
        }
        if updates.isInProgress {
            return .init(version: version, state: updates.trailingSettingsSummary, isBusy: true, key: "Follow")
        }
        if updates.needsRecoveryAttention { return state(updates.trailingSettingsSummary, true, "Review") }
        if updates.hasComputerUpdateAvailable || updates.phone?.advice == .updateComputer {
            return state(
                updates.status?.target.map { "\($0) is ready" } ?? "Update available", false, "See update")
        }
        return state(settled(version), false, nil)
    }

    private var phone: UpdateFacts.Device {
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        guard updates.needsPhoneUpdate else { return .init(version: build, state: settled(build)) }
        let ready = updates.phone?.pilotBuild.map { "\($0) is ready" } ?? "Update available"
        // Updating the phone first would leave it unable to talk to the computer.
        if updates.coordination == .computerFirst || updates.isInProgress {
            return .init(version: build, state: "\(ready), after your \(updates.deviceLabel)")
        }
        return .init(version: build, state: ready, key: channel == .testFlight ? "Open TestFlight" : "See how")
    }

    /// Nothing to install here. Unless Life has just confirmed it, the version stands alone.
    private func settled(_ version: String?) -> String? {
        updates.isConfirmedUpToDate ? "Up to date" : version == nil ? "Version unknown" : nil
    }

    private func follow() {
        close()
        door.openSettings(.updates, zoom: .system)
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

/// The computer and the phone side by side, each over the version it runs.
private struct UpdateFacts: View {
    struct Device {
        /// Nil: not known.
        let version: String?
        /// Nil: nothing sure to say beside the version.
        let state: String?
        var isFlagged = false
        var isBusy = false
        /// What its key says it does; nil when there is nothing to do.
        var key: String?
    }

    let computer: Device
    let phone: Device
    let follow: () -> Void
    let updatePhone: () -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.xl))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.row))
        layout {
            UpdateDevice(name: "Computer", device: computer, act: follow) {
                LaptopPicture().frame(width: Metrics.Settings.updateLaptop)
            }
            UpdateDevice(name: "Phone", device: phone, act: updatePhone) {
                HandsetPicture().frame(height: Metrics.Settings.updateHandset)
            }
        }
        .padding(.vertical, Metrics.Spacing.m)
    }
}

private struct UpdateDevice<Picture: View>: View {
    let name: String
    let device: UpdateFacts.Device
    let act: () -> Void
    @ViewBuilder let picture: Picture

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            picture.frame(height: Metrics.Settings.updatePicture, alignment: .bottom)
                .opacity(device.isBusy ? Metrics.Opacity.dim : 1)
                .overlay { if device.isBusy { Spinner() } }
                .accessibilityHidden(true)
            VStack(spacing: Metrics.Spacing.xs) {
                Text(device.version ?? "Unknown").font(.settingsFigure).foregroundStyle(Palette.fg)
                    .accessibleLineLimit().minimumScaleFactor(0.5)
                if let state = device.state {
                    Text(state).font(.line).foregroundStyle(device.isFlagged ? Palette.flag : Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.center)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(name)
            .accessibilityValue(
                [device.version.map { "Version \($0)" }, device.state].compactMap(\.self).joined(separator: ". "))
            if let key = device.key {
                GlassKey(title: key, action: act).accessibilityLabel("\(key), \(name)")
            }
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.standard, value: device.isBusy)
    }
}

#if DEBUG
    private struct UpdatesPreview: View {
        private static let states: [(computer: UpdateFacts.Device, phone: UpdateFacts.Device)] = [
            (.init(version: "4.18", state: "Up to date"), .init(version: "20260101.0900", state: "Up to date")),
            (
                .init(version: "4.17", state: "4.18 is ready", key: "See update"),
                .init(version: "20260101.0900", state: "20260102.0900 is ready, after your PC")
            ),
            (
                .init(version: "4.17", state: "Updating…", isBusy: true, key: "Follow"),
                .init(version: "20260101.0900", state: "Update available", key: "Open TestFlight")
            ),
            (
                .init(version: "4.17", state: "Needs attention", isFlagged: true, key: "Review"),
                .init(version: "20260101.0900", state: nil)
            ),
            (.init(version: nil, state: "Version unknown"), .init(version: nil, state: "Version unknown")),
        ]

        var body: some View {
            ScrollView {
                VStack(spacing: Metrics.Spacing.xl) {
                    ForEach(Self.states.indices, id: \.self) { index in
                        UpdateFacts(
                            computer: Self.states[index].computer, phone: Self.states[index].phone,
                            follow: { /* made up */  }, updatePhone: { /* made up */  })
                    }
                }
                .padding(.horizontal, Metrics.gutter)
            }
            .background(Palette.sheet)
        }
    }

    #Preview("Updates: calm, both ready, under way, failed, unknown") { UpdatesPreview() }
    #Preview("Updates, dark") { UpdatesPreview().preferredColorScheme(.dark) }
    #Preview("Updates, large text") { UpdatesPreview().dynamicTypeSize(.accessibility2) }
#endif
