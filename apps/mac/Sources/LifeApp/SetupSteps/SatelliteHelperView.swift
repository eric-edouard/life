import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Second-Mac view (Version B "Two computers").
/// Runs exclusively against isolated pre-init `bun life satellite ...` commands (never touching primary state or owner data).
struct SatelliteHelperView: View {
    let setup: Setup

    @State private var status: SatelliteStatus?
    @State private var pendingKey: SatellitePairKey?
    @State private var connectPhotos = true
    @State private var connectScreen = true
    @State private var connectFiles = false
    @State private var busy: String?
    @State private var notice: String?
    @State private var errorText: String?
    @State private var needsAgentInstallRetry = false
    @State private var showDisconnectAlert = false

    private static let pollInterval: Duration = .seconds(2)

    private static var localMacSymbol: String {
        var size = 0
        sysctlbyname("hw.model", nil, &size, nil, 0)
        guard size > 1 else { return "laptopcomputer" }
        var buf = [UInt8](repeating: 0, count: size)
        guard sysctlbyname("hw.model", &buf, &size, nil, 0) == 0 else { return "laptopcomputer" }
        let model = String(decoding: buf.prefix { $0 != 0 }, as: UTF8.self).lowercased()
        if model.contains("macmini") || model.contains("macstudio") || model.contains("macpro") {
            return "macmini"
        }
        if model.contains("imac") {
            return "desktopcomputer"
        }
        return "laptopcomputer"
    }

    var body: some View {
        Group {
            if let pendingKey {
                confirmView(pendingKey)
            } else if let status, status.paired {
                pairedView(status)
            } else {
                unpairedView
            }
        }
        .task {
            await pollStatus()
        }
        .alert("Disconnect \(hostDisplayName(status))?", isPresented: $showDisconnectAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive, action: startDisconnect)
        } message: {
            Text(
                "This Mac stops sending anything, and can run Life by itself again. What \(hostDisplayName(status)) already has stays."
            )
        }
    }

    private func hostDisplayName(_ st: SatelliteStatus?) -> String {
        if let n = st?.hostName, !n.isEmpty { return n }
        if let host = st?.origin.flatMap({ URL(string: $0)?.host }), !host.isEmpty { return host }
        return "your main Mac"
    }

    // MARK: - Unpaired: Paste key

    private var unpairedView: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Connect to your main Mac") }
            Part(at: 2) {
                Lead(
                    "On your main Mac, open Life, click your computer (or the L menu), then Add a computer → Copy key."
                )
            }
            Part(at: 3) {
                HStack(spacing: Brand.Spacing.s) {
                    Button(busy ?? "Paste key") {
                        pasteKeyFromClipboard()
                    }
                    .buttonStyle(CreamButton())
                    .disabled(busy != nil)
                    QuietChip(words: "Back") {
                        if setup.supervisor.currentRole == .parked || setup.supervisor.info?.moveParked == true {
                            setup.openMove(mode: .resting)
                        } else {
                            setup.openMove(mode: .choose)
                        }
                    }
                    .disabled(busy != nil)
                }
            }
            if let notice {
                Part(at: 4) { Sentence(notice) }
            }
            if let errorText {
                Part(at: 4) {
                    Text(errorText).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
            PrivacyLine(
                "You choose what this Mac shares. Life itself stays on your main Mac."
            )
        }
    }

    // MARK: - Single confirmation before connecting

    private func confirmView(_ key: SatellitePairKey) -> some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Connect to \(key.name)?") }
            Part(at: 2) {
                Text(key.host)
                    .font(Brand.sans(Brand.FontSize.caption))
                    .foregroundStyle(Brand.muted)
            }
            Part(at: 3) {
                Tile {
                    VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                        confirmToggleRow(
                            title: "Photos",
                            detail: "Sends photo descriptions, never pictures.",
                            isOn: $connectPhotos
                        )
                        confirmToggleRow(
                            title: "Remember the screen",
                            detail: "Replaces \(key.name)’s screen.",
                            isOn: $connectScreen
                        )
                        confirmToggleRow(
                            title: "Files",
                            detail: "Life on \(key.name) can find and read any file here, never change one.",
                            isOn: $connectFiles
                        )
                    }
                }
            }
            Part(at: 4) {
                HStack(spacing: Brand.Spacing.s) {
                    Button(busy ?? "Connect") {
                        Task { await pairWithKey(key) }
                    }
                    .buttonStyle(CreamButton())
                    .disabled(busy != nil)
                    Chip(words: "Not now") {
                        pendingKey = nil
                        errorText = nil
                    }
                    .disabled(busy != nil)
                }
            }
            if let errorText {
                Part(at: 5) {
                    Text(errorText).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
        }
    }

    private func confirmToggleRow(title: String, detail: String, isOn: Binding<Bool>) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
                Text(detail)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(Brand.muted)
            }
            Spacer()
            Toggle("", isOn: isOn)
                .labelsHidden()
                .fixedSize()
                .accessibilityLabel(title)
                .toggleStyle(LifeSwitchStyle())
                .disabled(busy != nil)
        }
    }

    // MARK: - Paired: same switches, live status, Allow only when missing

    private func pairedView(_ st: SatelliteStatus) -> some View {
        let hostName = hostDisplayName(st)
        let missing = Set(st.missingPermissions ?? [])
        let photosOn = st.collectors?.photos == true
        let screenOn = st.collectors?.screenWords == true
        let filesOn = st.files == true
        let photosMissing = photosOn && missing.contains("full_disk_access")
        let filesMissing = filesOn && missing.contains("full_disk_access")
        let screenMissing = screenOn && missing.contains("screen_recording")
        let isSendingPhotos =
            photosOn && !st.paused && !photosMissing
            && (st.photosTotal ?? 0) > 0
            && st.syncedPhotosCount < (st.photosTotal ?? 0)

        let title =
            st.tokenStatus == "reauth_required"
            ? "Pair again"
            : st.paused ? "Paused" : "Connected to \(hostName)"
        let subtitle: String =
            if st.tokenStatus == "reauth_required" {
                "This Mac stopped sharing. Pair again to resume."
            } else if st.paused {
                "Nothing is read or sent until you resume."
            } else if isSendingPhotos {
                "Sending your photos. You can close this window."
            } else {
                "Everything is up to date. You can close this window."
            }

        let photosDetail: String =
            if !photosOn {
                "Off"
            } else if photosMissing {
                "Allow Photos. Click Allow, then switch on Life in the list that opens."
            } else if st.paused {
                "Paused"
            } else if let total = st.photosTotal, total > 0, st.syncedPhotosCount < total {
                "\(st.syncedPhotosCount.formatted()) of \(total.formatted()) photos"
            } else {
                "Up to date"
            }

        let screenDetail: String =
            if !screenOn {
                "Off"
            } else if screenMissing {
                "Allow screen recording. Click Allow, then switch on Life in System Settings."
            } else if st.paused {
                "Paused"
            } else if st.screenSpoolCount > 0 {
                "\(st.screenSpoolCount) waiting"
            } else {
                "Up to date"
            }

        let filesDetail: String =
            if !filesOn {
                "Off"
            } else if filesMissing {
                "Allow files. Click Allow, then switch on Life in the list that opens."
            } else if st.tokenStatus == "reauth_required" {
                "Pair again to resume"
            } else if st.paused {
                "Paused"
            } else {
                "\(hostName) can find and read any file here"
            }

        let flowing =
            !st.paused && (photosOn || screenOn || filesOn) && !photosMissing && !screenMissing && !filesMissing
        return SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question(title) }
            Part(at: 2) { Lead(subtitle) }
            Part(at: 3) {
                Tile {
                    VStack(alignment: .leading, spacing: Brand.Spacing.m) {
                        HStack(spacing: Brand.Spacing.s) {
                            Image(systemName: Self.localMacSymbol)
                                .accessibilityHidden(true)
                            Image(systemName: "arrow.right")
                                .foregroundStyle(flowing ? Brand.ok : Brand.muted)
                                .accessibilityHidden(true)
                            Image(systemName: "macmini")
                                .accessibilityHidden(true)
                            Text("\(st.name ?? "This Mac") → \(hostName)")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                        }
                        collectorToggleRow(
                            title: "Photos",
                            detail: photosDetail,
                            isOn: photosOn,
                            isNeutral: photosOn && (st.paused || photosMissing),
                            isMissingPermission: photosMissing,
                            target: "photos",
                            allow: openFullDiskAccess
                        )
                        collectorToggleRow(
                            title: "Remember the screen",
                            detail: screenDetail,
                            isOn: screenOn,
                            isNeutral: screenOn && (st.paused || screenMissing),
                            isMissingPermission: screenMissing,
                            target: "screen-words",
                            allow: { Task { await allowScreen() } }
                        )
                        collectorToggleRow(
                            title: "Files",
                            detail: filesDetail,
                            isOn: filesOn,
                            isNeutral: filesOn && (st.paused || filesMissing),
                            isMissingPermission: filesMissing,
                            target: "files",
                            allow: openFullDiskAccess
                        )
                    }
                }
            }
            Part(at: 4) {
                HStack(spacing: Brand.Spacing.s) {
                    if st.tokenStatus == "reauth_required" {
                        Button(busy ?? "Paste key") {
                            pasteKeyFromClipboard()
                        }
                        .buttonStyle(CreamButton())
                        .disabled(busy != nil)
                    } else if st.paused {
                        Button(busy ?? "Resume") {
                            Task { await setPaused(false) }
                        }
                        .buttonStyle(CreamButton())
                        .disabled(busy != nil)
                    } else {
                        Chip(words: busy ?? "Pause") {
                            Task { await setPaused(true) }
                        }
                        .disabled(busy != nil)
                    }
                    Chip(words: "Disconnect") {
                        showDisconnectAlert = true
                    }
                    .disabled(busy != nil)
                }
            }
            if needsAgentInstallRetry {
                Part(at: 5) {
                    Button(busy ?? "Retry background sync") {
                        Task { await retryAgentInstall() }
                    }
                    .buttonStyle(CreamButton())
                    .disabled(busy != nil)
                }
            }
            if let notice {
                Part(at: 5) { Sentence(notice) }
            }
            if let errorText {
                Part(at: 5) {
                    Text(errorText).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                }
            }
            if let ver = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                !ver.isEmpty
            {
                Part(at: 6) {
                    Text("Life \(ver)")
                        .font(Brand.sans(Brand.TextSize.line))
                        .foregroundStyle(Brand.muted)
                }
            }
        }
    }

    private func collectorToggleRow(
        title: String,
        detail: String,
        isOn: Bool,
        isNeutral: Bool,
        isMissingPermission: Bool,
        target: String,
        allow: @escaping () -> Void
    ) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(Brand.sans(Brand.TextSize.body, Brand.Weight.semibold))
                    .foregroundStyle(Brand.fg)
                Text(detail)
                    .font(Brand.sans(Brand.TextSize.line))
                    .foregroundStyle(isMissingPermission ? Brand.flag : Brand.muted)
            }
            Spacer()
            if isMissingPermission {
                Chip(words: "Allow", small: true, act: allow)
                    .disabled(busy != nil)
            }
            Toggle(
                "",
                isOn: Binding(
                    get: { isOn },
                    set: { next in Task { await toggleCollector(target, enabled: next) } }
                )
            )
            .labelsHidden()
            .fixedSize()
            .accessibilityLabel(title)
            .toggleStyle(LifeSwitchStyle())
            .opacity(isNeutral ? 0.55 : 1.0)
            .disabled(busy != nil)
        }
    }

    // MARK: - Pre-init isolated commands

    private func pasteKeyFromClipboard() {
        errorText = nil
        notice = nil
        let raw = NSPasteboard.general.string(forType: .string) ?? ""
        switch SatellitePairKey.parseResult(raw) {
        case .success(let parsed):
            connectPhotos = true
            connectScreen = true
            connectFiles = false
            pendingKey = parsed
        case .failure:
            errorText = "There’s no key to paste yet. Click Copy key on your main Mac first."
        }
    }

    private func pollStatus() async {
        while !Task.isCancelled {
            await refreshStatus()
            guard await Setup.wait(Self.pollInterval) else { break }
        }
    }

    private func refreshStatus() async {
        if let read = await Helper.satelliteStatus() { status = read }
    }

    private func pairWithKey(_ key: SatellitePairKey) async {
        busy = "Connecting…"
        errorText = nil
        notice = nil
        defer { busy = nil }
        var args = ["satellite", "pair-url"]
        if !connectPhotos { args.append("--no-photos") }
        if !connectScreen { args.append("--no-screen") }
        if connectFiles { args.append("--files") }
        let res = await Helper.runSatellite(args, input: key.raw)
        await refreshStatus()
        if res.code == 0 {
            pendingKey = nil
            needsAgentInstallRetry = false
        } else if status?.paired == true, status?.tokenStatus == "ok" {
            pendingKey = nil
            needsAgentInstallRetry = true
            errorText = "Connected, but background sync didn’t start. Click Retry background sync."
        } else {
            errorText = "That key ran out or didn’t work. Click Copy key on your main Mac and try again."
        }
    }

    private func retryAgentInstall() async {
        busy = "Starting background sync…"
        errorText = nil
        defer { busy = nil }
        let res = await Helper.runSatellite(["satellite", "install-agent"])
        if res.code == 0 {
            needsAgentInstallRetry = false
            notice = "Background sync started."
        } else {
            errorText = "Background sync still couldn’t start. Try again."
        }
    }

    private func toggleCollector(_ target: String, enabled: Bool) async {
        busy = "Saving…"
        errorText = nil
        defer { busy = nil }
        _ = await Helper.runSatellite(["satellite", enabled ? "enable" : "disable", target])
        await refreshStatus()
    }

    private func openFullDiskAccess() {
        if let url = PermissionID.fullDiskAccess.settingsPaneURL { NSWorkspace.shared.open(url) }
    }

    private func allowScreen() async {
        busy = "Opening…"
        defer { busy = nil }
        await SetupHost.allowScreenOnSecondMac()
        await refreshStatus()
    }

    private func setPaused(_ pause: Bool) async {
        busy = pause ? "Pausing…" : "Resuming…"
        errorText = nil
        defer { busy = nil }
        _ = await Helper.runSatellite(["satellite", pause ? "pause" : "resume"])
        await refreshStatus()
    }

    private func startDisconnect() {
        Task { await disconnect() }
    }

    private func disconnect() async {
        let host = hostDisplayName(status)
        busy = "Disconnecting…"
        errorText = nil
        notice = nil
        defer { busy = nil }
        let res = await Helper.runSatellite(["satellite", "unpair"])
        if case .success(let reply) = HelperRead.parse(SatelliteUnpairReply.self, code: res.code, out: res.out) {
            notice =
                reply.remoteRevoked
                ? "Disconnected. \(host) keeps what Life already has."
                : reply.note
        }
        await refreshStatus()
    }
}
