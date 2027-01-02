import LifeActions
import LifeNavigation
import LifeSettingsMeta
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

extension VaultOnePassword.Status {
    func stageFacts(isMac: Bool) -> OnePasswordStage.Facts {
        .init(
            isConnected: connected, hasTool: opFound, isToolSupported: opSupported, vault: vaultName,
            opVersion: opVersion, isAutoSignIn: autoSignIn, isMac: isMac)
    }
}

/// 1Password on the owner's computer, rendered as a pushed `VaultPart.onePassword` page using the approved
/// `OnePasswordLook` visual grammar. The token leaves this view the moment it is sent, backgrounded, or closed.
struct VaultOnePasswordPage: View {
    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    @State private var status: VaultOnePassword.Status?
    @State private var token = ""
    @State private var hasToken = false
    @State private var isReading = true
    @State private var readBegan = Date()
    @State private var isChecking = false
    @State private var isDisconnecting = false
    @State private var failure: String?
    @State private var pendingAutoSignIn: Bool?
    @State private var didJustDisconnect = false

    private var isMac: Bool { !PhoneServices.keepsPaymentCards }

    var body: some View {
        let currentStatus = status ?? summary.onePassword.value
        let stage = OnePasswordStage(
            facts: currentStatus?.stageFacts(isMac: isMac),
            isReading: isReading,
            hasToken: hasToken,
            isChecking: isChecking
        )
        SettingsPageScaffold(
            title: stage.state == .reading ? "1Password" : "",
            ask: .security
        ) {
            if stage.state == .reading {
                PageLoading(since: readBegan)
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget * 5)
            } else {
                OnePasswordLook(
                    stage: stage,
                    token: $token,
                    isBusy: isChecking || isDisconnecting || (isReading && currentStatus != nil),
                    failure: isChecking ? failure : reachability.whyOutOfReach ?? failure,
                    isAutoSignIn: pendingAutoSignIn ?? currentStatus?.autoSignIn == true,
                    setAutoSignIn: setAutoSignIn,
                    onDisconnect: confirmDisconnect,
                    act: { act(stage) }
                )
                .disabled(reachability.isOutOfReach && stage.state != .unknown)

                if didJustDisconnect, let sessions = summary.retainedSessions.value, !sessions.isEmpty {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text("Sites you kept signed in stay so until you sign out of them.")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        VaultRowButton(
                            title: "Signed-in sites",
                            detail: VaultCopy.plural(sessions.count, "site"),
                            leading: { VaultIconTile(mark: .globe) },
                            zooming: { door.openSettings(.vaultPart(.sites), zoom: .from($0)) }
                        )
                    }
                    .padding(.top, Metrics.Spacing.l)
                }
            }
        }
        .privacySensitive()
        .task { await read() }
        .onChange(of: stage.state) { before, now in
            if before == .checking, now == .connected { Haptics.play(.success) }
        }
        .onChange(of: reachability.isOutOfReach) { _, isAway in
            if !isAway { readBackInReach() }
        }
        .onChange(of: scenePhase) { _, next in
            if next == .background { token = "" }
        }
        .onDisappear { token = "" }
    }

    private func act(_ stage: OnePasswordStage) {
        switch stage.state {
        case .reading, .checking: break
        case .unknown, .noTool, .toolTooOld: Task { await read() }
        case .start: Motion.animate { hasToken = true }
        case .paste: connect()
        case .connected:
            if stage.needsAttention {
                Task { await read() }
            } else {
                confirmDisconnect()
            }
        }
    }

    private func readBackInReach() {
        guard !isReading, !isChecking, !isDisconnecting, pendingAutoSignIn == nil else { return }
        Task { await read() }
    }

    private func read() async {
        readBegan = Date()
        (isReading, failure) = (true, nil)
        await write { try await settingsActions.readOnePasswordStatus() }
        isReading = false
    }

    private func connect() {
        guard !isChecking else { return }
        let sent = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sent.isEmpty else {
            failure = "Paste the token first."
            return
        }
        (token, isChecking, failure, didJustDisconnect) = ("", true, nil, false)
        Task<Void, Never> {
            await write { try await settingsActions.connectOnePassword(token: sent) }
            isChecking = false
        }
    }

    private func setAutoSignIn(_ enabled: Bool) {
        guard pendingAutoSignIn == nil else { return }
        (pendingAutoSignIn, failure) = (enabled, nil)
        Task<Void, Never> {
            await write { try await settingsActions.setOnePasswordAutoSignIn(enabled) }
            pendingAutoSignIn = nil
        }
    }

    private func confirmDisconnect() {
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Disconnect 1Password?",
                    message: "The token is deleted from your computer, and any 1Password sign-in in progress stops.",
                    action: "Disconnect", isDestructive: true
                ) {
                    (hasToken, isDisconnecting, failure) = (false, true, nil)
                    Task<Void, Never> {
                        let ok = await write { try await settingsActions.disconnectOnePassword() }
                        isDisconnecting = false
                        if ok { didJustDisconnect = true }
                    }
                }), zoom: .system)
    }

    @discardableResult
    private func write(_ ask: () async throws -> VaultOnePassword.Status) async -> Bool {
        do {
            let next = try await ask()
            status = next
            summary.updateOnePassword(next)
            return true
        } catch {
            let reason = MCPError.of(error)
            if reason != .cancelled { failure = reason.reason }
            return false
        }
    }
}

/// How connecting 1Password looks, whatever it waits for.
struct OnePasswordLook: View {
    let stage: OnePasswordStage
    @Binding var token: String
    var isBusy = false
    var failure: String?
    var isAutoSignIn = false
    var setAutoSignIn: (Bool) -> Void = { _ in /* previews */ }
    var onDisconnect: () -> Void = {}
    let act: () -> Void
    @FocusState private var isTyping: Bool

    private static let guides: [OnePasswordStage.State: (words: String, link: String)] = [
        .start: ("1Password’s guide", "https://developer.1password.com/docs/service-accounts/get-started/"),
        .noTool: ("How to install it", "https://developer.1password.com/docs/cli/get-started/"),
        .toolTooOld: ("How to update it", "https://developer.1password.com/docs/cli/get-started/"),
    ]

    private static let autoSignInDetail =
        "For a task you started, Life reads a site with the one saved login that matches, in a one-time session. "
        + "Codes, CAPTCHAs and anything beyond reading still ask you. A harmful page could make it ask for another "
        + "login in this vault, so keep sensitive ones out. Turning this off stops its sign-ins in progress."

    var body: some View {
        let isPaste = stage.state == .paste
        let isConnected = stage.state == .connected
        let isMain = !isConnected || stage.needsAttention
        VStack(spacing: Metrics.Spacing.l) {
            SetupStage(
                title: stage.title, lead: stage.lead, lines: stage.lines, failure: isPaste ? nil : failure,
                button: isPaste || isConnected ? nil : stage.button, isMain: isMain, isBusy: isBusy, id: primaryID,
                act: act
            ) {
                ConnectPicture(things: [(.onePassword, "1Password")], link: stage.link)
            }
            if isPaste {
                field
                VaultStatusLine(text: failure, isFlagged: true)
                Button(stage.button ?? "", action: act)
                    .buttonStyle(.pill(.filled, isBusy: isBusy, busyStatus: isBusy ? "Checking" : nil))
                    .disabled(isBusy)
                    .accessibilityIdentifier(AID.vaultConnect)
            }
            if isConnected {
                connectedFacts
                if stage.needsAttention {
                    VStack(spacing: Metrics.Spacing.s) {
                        Button("Check again", action: act)
                            .buttonStyle(.pill(.filled, isBusy: isBusy))
                            .disabled(isBusy)
                            .accessibilityIdentifier(AID.onePasswordNext)
                        Button("Disconnect", action: onDisconnect)
                            .buttonStyle(.pill(.quiet))
                            .disabled(isBusy)
                            .accessibilityIdentifier(AID.vaultDisconnect)
                    }
                } else {
                    SettingsSwitchLine(
                        title: "Sign in without asking", detail: Self.autoSignInDetail, isOn: isAutoSignIn,
                        set: setAutoSignIn)
                    Button("Disconnect", action: onDisconnect)
                        .buttonStyle(.pill(.quiet, isBusy: isBusy))
                        .disabled(isBusy)
                        .accessibilityIdentifier(AID.vaultDisconnect)
                }
            }
            if let guide = Self.guides[stage.state], let url = URL(string: guide.link) {
                Link(destination: url) {
                    Text(guide.words).font(.line).underline().foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).contentShape(.rect)
                }
            }
        }
        .motion(Motion.standard, value: stage)
    }

    private var connectedFacts: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let vault = stage.vault, !vault.isEmpty {
                factRow("Vault", value: vault)
            }
            let toolValue: String =
                if let version = stage.opVersion, !version.isEmpty {
                    stage.needsAttention ? "op \(version), too old" : "op \(version)"
                } else if stage.needsAttention {
                    "Not installed"
                } else {
                    "Installed"
                }
            factRow("Tool", value: toolValue)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func factRow(_ label: String, value: String) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text(label).font(.body15).foregroundStyle(Palette.muted)
            Spacer(minLength: Metrics.Spacing.s)
            Text(value).font(.body15).foregroundStyle(Palette.fg)
        }
        .accessibilityElement(children: .combine)
    }

    private var primaryID: String {
        stage.state == .connected && !stage.needsAttention ? AID.vaultDisconnect : AID.onePasswordNext
    }

    private var field: some View {
        VStack(spacing: Metrics.Spacing.compact) {
            Text("Service account token").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            SecureField("Service account token", text: $token, prompt: Text(verbatim: ""))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .font(.body15).foregroundStyle(Palette.fg).tint(Palette.fg)
                .focused($isTyping).onSubmit(act)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.askDisc)
                .background {
                    RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous).fill(Palette.tint)
                        .onTapGesture { isTyping = true }.accessibilityHidden(true)
                }
                .accessibilityIdentifier(AID.vaultToken)
        }
    }
}

#if DEBUG
    private struct OnePasswordStates: View {
        var facts: OnePasswordStage.Facts?
        var hasToken = false
        var isChecking = false
        var failure: String?

        var body: some View {
            ScrollView {
                OnePasswordLook(
                    stage: OnePasswordStage(
                        facts: facts, isReading: false, hasToken: hasToken, isChecking: isChecking),
                    token: .constant(""), isBusy: isChecking, failure: failure
                ) { /* made up */  }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    private let ready = OnePasswordStage.Facts(isConnected: false, hasTool: true, isToolSupported: true, vault: nil)

    #Preview("1Password: start") { OnePasswordStates(facts: ready) }
    #Preview("1Password: token") {
        OnePasswordStates(facts: ready, hasToken: true, failure: "Paste the token first.")
    }
    #Preview("1Password: checking") { OnePasswordStates(facts: ready, isChecking: true) }
    #Preview("1Password: tool missing") {
        OnePasswordStates(facts: .init(isConnected: false, hasTool: false, isToolSupported: false, vault: nil))
    }
    #Preview("1Password: old tool, dark") {
        OnePasswordStates(
            facts: .init(isConnected: false, hasTool: true, isToolSupported: false, vault: nil, opVersion: "2.16")
        )
        .preferredColorScheme(.dark)
    }
    #Preview("1Password: connected") {
        OnePasswordStates(
            facts: .init(isConnected: true, hasTool: true, isToolSupported: true, vault: "Household", opVersion: "2.30")
        )
    }
    #Preview("1Password: needs attention") {
        OnePasswordStates(
            facts: .init(
                isConnected: true, hasTool: true, isToolSupported: false, vault: "Household", opVersion: "2.16"))
    }
#endif
