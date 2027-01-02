import LifeNavigation
import LifeSettingsMeta
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

extension VaultOnePassword.Status {
    var facts: OnePasswordStage.Facts {
        .init(
            isConnected: connected, hasTool: opFound, isToolSupported: opSupported, vault: vaultName,
            isAutoSignIn: autoSignIn)
    }
}

/// 1Password on his computer: a read-only service account's token for one vault, pasted here, or disconnected. The token
/// leaves this view the moment it is sent, or the view closes; nothing of it is kept on the phone.
struct OnePasswordSheet: View {
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @State private var status: VaultOnePassword.Status?
    @State private var token = ""
    @State private var hasToken = false
    @State private var isReading = true
    @State private var isChecking = false
    @State private var isDisconnecting = false
    @State private var failure: String?
    /// His newest tap on the switch, until his computer answers.
    @State private var pendingAutoSignIn: Bool?

    var body: some View {
        let stage = OnePasswordStage(
            facts: status?.facts, isReading: isReading, hasToken: hasToken, isChecking: isChecking)
        OnePasswordLook(
            stage: stage, token: $token, isBusy: isChecking || isDisconnecting || isReading && status != nil,
            failure: isChecking ? failure : life.whyOutOfReach ?? failure,
            isAutoSignIn: pendingAutoSignIn ?? status?.autoSignIn == true, setAutoSignIn: setAutoSignIn
        ) { act(stage) }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .task { await read() }
        .onChange(of: stage.state) { before, now in
            if before == .checking, now == .connected { Haptics.play(.success) }
        }
        .onChange(of: life.isOutOfReach) { _, isAway in
            if !isAway { readBackInReach() }
        }
        .onDisappear { token = "" }
    }

    private func act(_ stage: OnePasswordStage) {
        switch stage.state {
        case .reading, .checking: break
        case .unknown, .noTool, .toolTooOld: Task { await read() }
        case .start: Motion.animate { hasToken = true }
        case .paste: connect()
        case .connected: confirmDisconnect()
        }
    }

    /// What it says now, the token typed here kept.
    private func readBackInReach() {
        guard !isReading, !isChecking, !isDisconnecting, pendingAutoSignIn == nil else { return }
        Task { await read() }
    }

    private func read() async {
        (isReading, failure) = (true, nil)
        await write { try await life.readOnePasswordStatus() }
        isReading = false
    }

    private func connect() {
        guard !isChecking else { return }
        let sent = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sent.isEmpty else {
            failure = "Paste the token first."
            return
        }
        (token, isChecking, failure) = ("", true, nil)
        Task<Void, Never> {
            await write { try await life.connectOnePassword(token: sent) }
            isChecking = false
        }
    }

    private func setAutoSignIn(_ enabled: Bool) {
        guard pendingAutoSignIn == nil else { return }
        (pendingAutoSignIn, failure) = (enabled, nil)
        Task<Void, Never> {
            await write { try await life.setOnePasswordAutoSignIn(enabled) }
            pendingAutoSignIn = nil
        }
    }

    private func confirmDisconnect() {
        door.open(
            .confirm(
                .init(
                    title: "Disconnect 1Password?",
                    message: "The token is deleted from your computer, and any 1Password sign-in in progress stops.",
                    action: "Disconnect", isDestructive: true
                ) {
                    (hasToken, isDisconnecting, failure) = (false, true, nil)
                    Task<Void, Never> {
                        await write { try await life.disconnectOnePassword() }
                        isDisconnecting = false
                    }
                }), zoom: .system)
    }

    /// What his computer answers is what shows; a failure keeps what was known and says why.
    private func write(_ ask: () async throws -> VaultOnePassword.Status) async {
        do {
            status = try await ask()
        } catch {
            let reason = MCPError.of(error)
            if reason != .cancelled { failure = reason.reason }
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
        VStack(spacing: Metrics.Spacing.l) {
            SetupStage(
                title: stage.title, lead: stage.lead, lines: stage.lines, failure: isPaste ? nil : failure,
                button: isPaste ? nil : stage.button, isMain: stage.state != .connected, isBusy: isBusy, id: id,
                act: act
            ) {
                ConnectPicture(things: [(.onePassword, "1Password")], link: stage.link)
            }
            if isPaste {
                field
                SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
                Button(stage.button ?? "", action: act).buttonStyle(.pill(.filled, isBusy: isBusy))
                    .disabled(isBusy).accessibilityIdentifier(AID.vaultConnect)
            }
            if stage.state == .connected {
                SettingsSwitchLine(
                    title: "Sign in without asking", detail: Self.autoSignInDetail, isOn: isAutoSignIn,
                    set: setAutoSignIn)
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

    private var id: String { stage.state == .connected ? AID.vaultDisconnect : AID.onePasswordNext }

    private var field: some View {
        VStack(spacing: Metrics.Spacing.compact) {
            Text("Service account token").font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
            SecureField("Service account token", text: $token, prompt: Text(verbatim: ""))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .font(.body15).foregroundStyle(Palette.fg).tint(Palette.fg)
                .focused($isTyping).onSubmit(act)
                .padding(.horizontal, Metrics.Spacing.l)
                .frame(minHeight: Metrics.askDisc)
                // The field's padding takes the tap too.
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
        OnePasswordStates(facts: .init(isConnected: false, hasTool: true, isToolSupported: false, vault: nil))
            .preferredColorScheme(.dark)
    }
    #Preview("1Password: connected") {
        OnePasswordStates(facts: .init(isConnected: true, hasTool: true, isToolSupported: true, vault: "For Life"))
    }
    #Preview("1Password: unknown") { OnePasswordStates(failure: "Your computer didn’t answer.") }
    #Preview("1Password: start, large text") {
        OnePasswordStates(facts: ready).dynamicTypeSize(.accessibility3)
    }
#endif
