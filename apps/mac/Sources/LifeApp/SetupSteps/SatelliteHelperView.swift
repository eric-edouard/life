import AppKit
import LifeAppCore
import LifeAppWire
import SwiftUI

/// Parked-MacBook helper view (Version B "Two computers").
/// Runs exclusively against isolated pre-init `bun life satellite ...` commands (never touching primary state or owner data).
struct SatelliteHelperView: View {
    let setup: Setup

    @State private var status: SatelliteStatus?
    @State private var pasteLink = ""
    @State private var confirmedHost: String?
    @State private var busy: String?
    @State private var notice: String?
    @State private var errorText: String?
    @State private var needsAgentInstallRetry = false
    @State private var showDisconnectAlert = false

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

    private var parsedHost: String? {
        let trimmed = pasteLink.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
            url.scheme?.lowercased() == "https",
            let host = url.host, !host.isEmpty,
            url.path == "/satellite-pair",
            let fragment = url.fragment, !fragment.isEmpty
        else { return nil }
        return host
    }

    var body: some View {
        Group {
            if let status, status.paired {
                pairedView(status)
            } else {
                unpairedView
            }
        }
        .task { await refreshStatus() }
        .alert("Disconnect this helper?", isPresented: $showDisconnectAlert) {
            Button("Cancel", role: .cancel) {}
            Button("Disconnect", role: .destructive, action: startDisconnect)
        } message: {
            Text("Its photos and screen stop sending. Queued captures on this Mac are deleted.")
        }
    }

    // MARK: - Unpaired (paste-only link with explicit destination host confirmation)

    private var unpairedView: some View {
        SetupPage(setup: setup, answer: nil, act: {}) {
            Part(at: 0) { Mark() }
            Part(at: 1) { Question("Use this Mac as a helper") }
            Part(at: 2) {
                Lead(
                    "Open Life on your main computer, click your computer (or the L menu), then Add a computer and copy the link. Paste it below."
                )
            }
            Part(at: 3) {
                Tile {
                    VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                        SecureField("Paste pairing link", text: $pasteLink)
                            .textFieldStyle(.roundedBorder)
                            .disabled(busy != nil)
                        if let host = parsedHost {
                            Sentence("Connect to \(host)?")
                            Button(busy ?? "Connect to \(host)") {
                                Task { await pairWithPastedLink() }
                            }
                            .buttonStyle(CreamButton())
                            .disabled(busy != nil)
                        } else if !pasteLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            Text("Paste the full https:// link from your main computer.")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.flag)
                        }
                    }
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
            Part(at: 5) {
                HStack(spacing: Brand.Spacing.s) {
                    QuietChip(words: "Back") {
                        setup.openMove(mode: .resting)
                    }
                    .disabled(busy != nil)
                    QuietChip(words: "Move Life back here") {
                        setup.openMove(mode: .arrive)
                    }
                    .disabled(busy != nil)
                }
            }
            PrivacyLine(
                "Only photo descriptions and screen words are sent, never pictures. Life itself stays on your main computer."
            )
        }
    }

    // MARK: - Paired (Version B river + switches + Pause/Resume + Disconnect)

    private func pairedView(_ st: SatelliteStatus) -> some View {
        let hostLabel = st.origin.flatMap { URL(string: $0)?.host } ?? "your main computer"
        let title =
            st.tokenStatus == "reauth_required"
            ? "Pair again"
            : st.paused ? "Paused" : "Helping \(hostLabel)"
        let subtitle =
            st.tokenStatus == "reauth_required"
            ? "This Mac stopped reading your photos and screen. Pair again to resume."
            : st.paused
                ? "No photos or screen words are read or sent until you resume. Queued items stay safe (your main computer still sees that this Mac is paused)."
                : "Sending photos and screen words in the background."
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
                                .foregroundStyle(st.paused ? Brand.muted : Brand.ok)
                                .accessibilityHidden(true)
                            Image(systemName: "desktopcomputer")
                                .accessibilityHidden(true)
                            Text("This Mac → \(hostLabel)")
                                .font(Brand.sans(Brand.TextSize.line))
                                .foregroundStyle(Brand.muted)
                        }
                        collectorToggleRow(
                            title: "Photos",
                            detail: "\(st.syncedPhotosCount) synced",
                            isOn: st.collectors?.photos == true,
                            target: "photos",
                            settingsURL: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
                        )
                        collectorToggleRow(
                            title: "Remember the screen",
                            detail: st.screenSpoolCount > 0 ? "\(st.screenSpoolCount) waiting" : "Up to date",
                            isOn: st.collectors?.screenWords == true,
                            target: "screen-words",
                            settingsURL: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
                        )
                    }
                }
            }
            Part(at: 4) {
                HStack(spacing: Brand.Spacing.s) {
                    if st.paused {
                        Button(busy ?? "Resume") {
                            Task { await setPaused(false) }
                        }
                        .buttonStyle(CreamButton())
                        .disabled(busy != nil)
                    } else {
                        QuietChip(words: busy ?? "Pause") {
                            Task { await setPaused(true) }
                        }
                        .disabled(busy != nil)
                    }
                    QuietChip(words: "Disconnect") {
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
            Part(at: 6) {
                VStack(alignment: .leading, spacing: Brand.Spacing.s) {
                    if let ver = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
                        !ver.isEmpty
                    {
                        Text("Life \(ver)")
                            .font(Brand.sans(Brand.TextSize.line))
                            .foregroundStyle(Brand.muted)
                    }
                    QuietChip(words: "Move Life back here") {
                        setup.openMove(mode: .arrive)
                    }
                    .disabled(busy != nil)
                }
            }
        }
    }

    private func collectorToggleRow(
        title: String,
        detail: String,
        isOn: Bool,
        target: String,
        settingsURL: String
    ) -> some View {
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
            if isOn, let url = URL(string: settingsURL) {
                QuietChip(words: "Access") {
                    NSWorkspace.shared.open(url)
                }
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
            .disabled(busy != nil)
        }
    }

    // MARK: - Pre-init isolated commands

    private func refreshStatus() async {
        let res = await Helper.runSatellite(["satellite", "status"])
        if case .success(let decoded) = HelperRead.parse(SatelliteStatus.self, code: res.code, out: res.out) {
            status = decoded
        }
    }

    private func pairWithPastedLink() async {
        let link = pasteLink.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !link.isEmpty else { return }
        busy = "Connecting…"
        errorText = nil
        notice = nil
        defer { busy = nil }
        let res = await Helper.runSatellite(["satellite", "pair-url"], input: link)
        await refreshStatus()
        if res.code == 0 {
            pasteLink = ""
            needsAgentInstallRetry = false
        } else if status?.paired == true {
            pasteLink = ""
            needsAgentInstallRetry = true
            errorText = "Connected, but background sync didn’t start. Click Retry background sync."
        } else {
            errorText = "Couldn’t connect. Check that the link is fresh (valid for 5 minutes) and try again."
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
        busy = "Disconnecting…"
        errorText = nil
        notice = nil
        defer { busy = nil }
        let res = await Helper.runSatellite(["satellite", "unpair"])
        if case .success(let reply) = HelperRead.parse(SatelliteUnpairReply.self, code: res.code, out: res.out) {
            notice = reply.note
        }
        await refreshStatus()
    }
}
