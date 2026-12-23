import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The sign-ins Life may use: the logins kept on this phone, listed after Face ID and never with a password, and the one
/// 1Password vault he granted.
struct SavedLoginsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    /// Nil until Face ID let him see them.
    @State private var shown: [SavedLogin]?
    /// The paired computer's password is kept here: its one row, to delete it.
    @State private var isPasswordKept = false

    var body: some View {
        let count = shown?.count ?? life.savedLogins.list().count
        SettingsPageScaffold(title: "Saved logins", question: "Which sign-ins can Life use?", ask: .privacy) {
            if isPasswordKept { passwordRow }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Saved on this phone").font(.rowTitle).foregroundStyle(Palette.fg)
                Text(
                    count == 0
                        ? "None yet. Sign in on a card, then tap Save login."
                        : count == 1 ? "1 login" : "\(count) logins"
                )
                .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, Metrics.Spacing.s)
            if let shown {
                ForEach(shown, content: row)
            } else if count > 0 {
                Button("Show logins", action: show).buttonStyle(.pill(.filled))
            }
            SettingsGroupTitle(title: "1Password").padding(.top, Metrics.Spacing.l)
            OnePasswordPart()
        }
        .onAppear { isPasswordKept = life.isMacPasswordKept }
        .onDisappear { shown = nil }
    }

    private var passwordRow: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Glyph(.lock, size: 20).foregroundStyle(Palette.fg).frame(width: Metrics.tapTarget)
                .accessibilityHidden(true)
            SettingsRowWords(title: "Computer password", detail: "Kept on this phone for Run once", isFlagged: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            GlassKey(title: "Delete", action: confirmDeletePassword)
                .accessibilityLabel("Delete the computer password")
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func confirmDeletePassword() {
        door.open(
            .confirm(
                .init(
                    title: "Delete the computer password?",
                    message: "You type it again the next time you run something.",
                    action: "Delete", isDestructive: true
                ) {
                    if let link = life.pairedComputer { life.macPassword.forget(link) }
                    isPasswordKept = life.isMacPasswordKept
                }))
    }

    private func row(_ login: SavedLogin) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            ProductTile(product: KnownProduct(host: login.origin.host), name: login.origin.text)
                .privacySensitive()
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(login.origin.text).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(login.account).font(.line).foregroundStyle(Palette.muted)
            }
            .privacySensitive()
            .frame(maxWidth: .infinity, alignment: .leading)
            GlassKey(title: "Delete") { confirmDelete(login) }
                .accessibilityLabel("Delete the login for \(login.origin.text)")
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func show() {
        Task {
            guard await LifeStore.authenticateDeviceOwner(reason: "See your saved logins") else { return }
            shown = life.savedLogins.list()
        }
    }

    private func confirmDelete(_ login: SavedLogin) {
        door.open(
            .confirm(
                .init(
                    title: "Delete this login?", message: "\(login.account) on \(login.origin.text)", action: "Delete",
                    isDestructive: true
                ) {
                    life.savedLogins.delete(login)
                    shown = life.savedLogins.list()
                }))
    }
}

/// 1Password on his computer: a read-only service account's token scoped to one vault, pasted here, or disconnected. The
/// token field clears on submit and whenever this view disappears; nothing is kept on the phone.
private struct OnePasswordPart: View {
    @Environment(LifeStore.self) private var life

    @State private var status: VaultOnePassword.Status?
    @State private var token = ""
    @State private var isLoading = false
    /// He tapped Connect: what it takes shows under it.
    @State private var isConnecting = false
    @State private var isSaving = false
    @State private var failure: String?

    private static let cliDocsURL = "https://developer.1password.com/docs/cli/get-started/"
    private static let serviceAccountDocsURL = "https://developer.1password.com/docs/service-accounts/get-started/"
    /// The service account guide, in order. A service account can never see the built-in Personal, Private or
    /// Employee vaults, so step 1 is the one most people miss.
    private static let connectSteps = [
        "Put the logins you want Life to use in a vault other than Personal or Private. 1Password never lets a service account see those.",
        "On 1password.com, open Developer, then Service Accounts, and create one with read access to that vault only.",
        "Copy the token it shows once, and paste it below.",
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(spacing: Metrics.Spacing.m) {
                ProductTile(product: .onePassword, name: "1Password", isOn: status?.connected == true)
                SettingsRowWords(
                    title: status.map { $0.connected ? "Connected" : "Not connected" } ?? "Unknown",
                    detail: headerDetail, isFlagged: false
                )
                .frame(maxWidth: .infinity, alignment: .leading)
                if status?.connected == false, !isConnecting {
                    GlassKey(title: "Connect") { Motion.animate { isConnecting = true } }
                }
            }
            if let status {
                if status.connected || isConnecting { content(for: status).appears() }
            } else if isLoading {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Checking 1Password on your computer").font(.line).foregroundStyle(Palette.muted)
                }
            } else {
                Button("Try again", action: refreshTapped).buttonStyle(.pill(.quiet, size: .compact))
                    .disabled(life.isOutOfReach)
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
        }
        .task { await refresh() }
        .onDisappear { token = "" }
    }

    /// The vault he granted, or the one thing to know before he does.
    private var headerDetail: String {
        guard let status, status.connected else { return "Life asks before it uses a login" }
        return [status.vaultName ?? "1Password vault", status.opVersion.map { "op \($0)" }].compactMap(\.self)
            .joined(separator: ", ")
    }

    @ViewBuilder private func content(for status: VaultOnePassword.Status) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if status.connected {
                Text(
                    "Life reads only the vault you granted to this service account. Disconnecting deletes the token from your computer and closes any active 1Password sign-in."
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                Button(action: disconnect) {
                    if isSaving { Spinner(size: .small) } else { Text("Disconnect") }
                }
                .buttonStyle(.pill(.quiet, size: .compact))
                .disabled(isSaving || life.isOutOfReach)
                .accessibilityIdentifier(AID.vaultDisconnect)
            } else if !status.opFound {
                Text(
                    "Install the 1Password CLI (op 2.18 or later) on your computer with Homebrew (brew install --cask 1password-cli) or 1Password’s installer. One-time sign-in works without 1Password."
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                if let url = URL(string: Self.cliDocsURL) {
                    Link("Install 1Password CLI", destination: url)
                        .font(.line)
                        .foregroundStyle(Palette.ai)
                }
                Button("Check again", action: refreshTapped)
                    .buttonStyle(.pill(.quiet, size: .compact))
                    .disabled(isLoading || life.isOutOfReach)
            } else if !status.opSupported {
                Text(
                    "Update 1Password CLI (op) on your computer to 2.18 or later. One-time sign-in works without 1Password."
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                if let url = URL(string: Self.cliDocsURL) {
                    Link("Update 1Password CLI", destination: url)
                        .font(.line)
                        .foregroundStyle(Palette.ai)
                }
                Button("Check again", action: refreshTapped)
                    .buttonStyle(.pill(.quiet, size: .compact))
                    .disabled(isLoading || life.isOutOfReach)
            } else {
                ForEach(Array(Self.connectSteps.enumerated()), id: \.offset) { index, step in
                    Text("\(index + 1). \(step)")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let url = URL(string: Self.serviceAccountDocsURL) {
                    Link("Create a service account", destination: url)
                        .font(.line)
                        .foregroundStyle(Palette.ai)
                }
                SecureField(
                    "Service account token",
                    text: $token,
                    prompt: Text("Service account token").foregroundStyle(Palette.muted)
                )
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .tint(Palette.fg)
                .padding(.horizontal, Metrics.gutter)
                .frame(minHeight: Metrics.askDisc)
                .pillFill(Palette.tint)
                .onSubmit(connect)
                .accessibilityIdentifier(AID.vaultToken)
                Button(action: connect) {
                    if isSaving { Spinner(size: .small) } else { Text("Connect") }
                }
                .buttonStyle(.pill(.filled, size: .compact))
                .disabled(!canConnect)
                .accessibilityIdentifier(AID.vaultConnect)
            }
        }
    }

    private var trimmedToken: String { token.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canConnect: Bool { !isSaving && !trimmedToken.isEmpty && !life.isOutOfReach }

    private func refreshTapped() {
        Task { await refresh() }
    }

    private func refresh() async {
        isLoading = true
        failure = nil
        defer { isLoading = false }
        do {
            status = try await life.readOnePasswordStatus()
        } catch {
            let reason = MCPError.of(error)
            if reason != .cancelled { failure = reason.reason }
        }
    }

    private func connect() {
        guard canConnect else { return }
        let submitted = trimmedToken
        token = ""
        isSaving = true
        failure = nil
        Task {
            defer { isSaving = false }
            do {
                status = try await life.connectOnePassword(token: submitted)
            } catch {
                failure = MCPError.of(error).reason
            }
        }
    }

    private func disconnect() {
        guard !isSaving, !life.isOutOfReach else { return }
        token = ""
        isSaving = true
        failure = nil
        Task {
            defer { isSaving = false }
            do {
                status = try await life.disconnectOnePassword()
            } catch {
                failure = MCPError.of(error).reason
            }
        }
    }
}

#if DEBUG
    // This phone's own saved logins never show in a preview: the simulator has none.
    #Preview("Saved logins, unknown 1Password") { PrivacyPreview { SavedLoginsPage() } }
#endif
