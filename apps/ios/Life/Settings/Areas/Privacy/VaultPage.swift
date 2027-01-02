import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// What Life may use for him, on his yes each time: the payment cards kept on this phone (brand, last four digits and
/// expiry), its logins, listed after Face ID and never with a password, and the one 1Password vault he granted.
struct VaultPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(OutsideThreadDoor.self) private var door
    /// Nil until Face ID let him see them.
    @Environment(\.scenePhase) private var phase
    @State private var storeError: String?
    @State private var shown: [SavedLogin]?
    @State private var cards: [SavedCard] = []
    @State private var method = InlineFaceID.Method.passcode
    @State private var status: VaultOnePassword.Status?
    @State private var isReading = true
    /// The paired computer's password is kept here: its one row, to delete it.
    @State private var passwordLink: String?
    @State private var passwordDeleteFailed = false
    private var isPasswordKept: Bool { passwordLink != nil }
    @State private var retainedSessions: [SiteSignIn.RetainedSession] = []
    @State private var sessionsReadError: String?
    @State private var revokeStatusLine: String?

    var body: some View {
        let total = shown?.count ?? vault.status?.logins
        let count = total ?? 0
        SettingsPageScaffold(
            title: "Your Vault", question: "On this \(DestinationCopy.device), behind \(behind). You approve each use.",
            ask: .security
        ) {
            if let storeError { SettingsNoteLine(text: storeError) }
            VaultSyncSection { vault.revision += 1 }
            if PhoneServices.keepsPaymentCards {
                SettingsGroupTitle(title: "Cards")
                ForEach(cards, content: cardRow)
                SettingsRowButton(
                    title: "Add a card", detail: "From your password app, or type it",
                    mark: .plus, id: "vault.addCard",
                    zooming: { door.open(.vault(.addCard), zoom: .from($0)) }
                )
            }
            SettingsGroupTitle(title: "Logins")
            if isPasswordKept { passwordRow }
            if passwordDeleteFailed { SettingsNoteLine(text: "Couldn’t delete the computer password. Try again.") }
            // "None yet" would deny the password shown right above it.
            if total == nil, vault.status == nil {
                SettingsNoteLine(text: "Checking…")
            } else if total == nil {
                SettingsNoteLine(text: "Couldn’t read saved logins.")
            } else if count == 0, !isPasswordKept {
                Text("None yet. When Life asks you to sign in somewhere, tap Save login there.")
                    .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            } else if count == 0 {
                EmptyView()
            } else if let shown {
                ForEach(shown, content: row)
            } else {
                VStack(spacing: Metrics.Spacing.l) {
                    LockedLogins(count: count)
                    SettingsNoteLine(
                        text: count == 1
                            ? "1 login on this \(DestinationCopy.device)"
                            : "\(count) logins on this \(DestinationCopy.device)")
                    Button(showWords, action: show).buttonStyle(.pill(.filled))
                }
            }
            SettingsRowButton(
                title: "Bring logins", detail: "Apple Passwords, 1Password, Chrome",
                mark: .plus, id: "vault.bringLogins",
                zooming: { door.open(.vault(.loginSources), zoom: .from($0)) }
            )
            if !retainedSessions.isEmpty || sessionsReadError != nil || revokeStatusLine != nil {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("Signed in on your computer")
                        .font(.bodyStrong).foregroundStyle(Palette.fg)
                        .padding(.top, Metrics.Spacing.l)
                    ForEach(retainedSessions, content: retainedSessionRow)
                    if let sessionsReadError {
                        SettingsNoteLine(text: sessionsReadError)
                    }
                    if let revokeStatusLine {
                        SettingsNoteLine(text: revokeStatusLine)
                    }
                }
            }
            SettingsRowButton(
                title: "1Password", detail: onePassword,
                tile: ProductTile(product: .onePassword, name: "1Password", isOn: status?.connected != false),
                id: AID.onePassword,
                zooming: {
                    door.open(.settings(.privacySheet(.onePassword)), zoom: .from($0))
                }
            )
            .padding(.top, Metrics.Spacing.l)
        }
        .task { method = await LifeStore.ownerCheckMethod() }
        // Read again once its sheet is gone: he may have connected it there.
        .task(id: door.isSettingsUncovered) { if door.isSettingsUncovered { await read() } }
        .onAppear {
            if passwordLink != life.pairedComputer {
                passwordLink = nil
                passwordDeleteFailed = false
            }
            if let link = life.pairedComputer, let kept = vault.macPassword.presence(for: link) {
                passwordLink = kept ? link : nil
                if !kept { passwordDeleteFailed = false }
            }
            refreshVault()
        }
        .onChange(of: vault.revision) {
            refreshVault()
        }
        .onChange(of: phase) { if phase == .background { shown = nil } }
        .onDisappear { shown = nil }
    }

    private func refreshVault(reveal: Bool = false) {
        storeError = nil
        if PhoneServices.keepsPaymentCards {
            if let next = vault.savedCards.available() {
                cards = next
            } else {
                storeError = "Couldn’t refresh saved cards."
            }
        }
        if reveal || shown != nil {
            if let next = vault.savedLogins.available() {
                shown = next
            } else {
                storeError = "Couldn’t refresh saved logins."
            }
        }
    }

    private var behind: String {
        switch method {
        case .faceID: "Face ID"
        case .touchID: "Touch ID"
        case .opticID: "Optic ID"
        case .passcode: "your passcode"
        }
    }

    private var showWords: String {
        "Show with \(behind)"
    }

    private var onePassword: String {
        guard let status else { return isReading ? "Asking your computer" : "Unknown" }
        if status.connected && (!status.opFound || !status.opSupported) { return "Needs attention" }
        guard status.connected else { return "Not connected" }
        return status.autoSignIn ? "Connected. Signs in without asking" : "Connected. Life asks before it uses a login"
    }

    private func read() async {
        isReading = true
        async let onePasswordRead: VaultOnePassword.Status? = {
            do { return try await life.readOnePasswordStatus() } catch { return nil }
        }()
        async let sessionsRefresh: Void = readSessions()
        status = await onePasswordRead
        await sessionsRefresh
        isReading = false
    }

    private func readSessions() async {
        do {
            retainedSessions = try await life.readRetainedSessions()
            sessionsReadError = nil
        } catch is CancellationError {
            return
        } catch {
            if MCPError.of(error) == .cancelled { return }
            sessionsReadError = "Life couldn’t check which sites are signed in."
        }
    }

    private func retainedSessionRow(_ session: SiteSignIn.RetainedSession) -> some View {
        let detail = session.state == "revoking" ? "\(session.account) · Signing out…" : session.account
        return HStack(spacing: Metrics.Spacing.m) {
            ProductTile(product: KnownProduct(host: session.host), name: session.siteLabel)
            SettingsRowWords(title: session.siteLabel, detail: detail, isFlagged: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button("Sign out") { confirmRevoke(session) }
                .buttonStyle(.pill(.quiet, size: .compact))
                .accessibilityLabel("Sign out of \(session.siteLabel)")
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func confirmRevoke(_ session: SiteSignIn.RetainedSession) {
        door.open(
            .confirm(
                .init(
                    title: "Sign out on your computer?",
                    message: "\(session.account) on \(session.siteLabel)",
                    action: "Sign out", isDestructive: true
                ) {
                    Task {
                        let outcome: SiteSignIn.RevokeSessionOutcome
                        do {
                            outcome = try await life.revokeRetainedSession(id: session.id)
                        } catch {
                            revokeStatusLine = "Life couldn’t sign out of \(session.siteLabel). Try again."
                            return
                        }
                        revokeStatusLine =
                            outcome == .pending
                            ? "Signing out of \(session.siteLabel) will finish once the browser closes."
                            : nil
                        await readSessions()
                    }
                }), zoom: .system)
    }

    private var passwordRow: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Glyph(.lock, size: 20).foregroundStyle(Palette.fg).frame(width: Metrics.Settings.rowTile)
                .accessibilityHidden(true)
            SettingsRowWords(title: "Computer password", detail: "Kept on this phone for Run once", isFlagged: false)
                .frame(maxWidth: .infinity, alignment: .leading)
            deleteKey("Delete the computer password", action: confirmDeletePassword)
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func deleteKey(_ label: String, action: @escaping () -> Void) -> some View {
        Button("Delete", action: action)
            .buttonStyle(.pill(.quiet, size: .compact))
            .accessibilityLabel(label)
    }

    private func confirmDeletePassword() {
        guard let link = passwordLink else { return }
        door.open(
            .confirm(
                .init(
                    title: "Delete the computer password?",
                    message: "You type it again the next time you run something.",
                    action: "Delete", isDestructive: true
                ) {
                    passwordDeleteFailed = life.pairedComputer != link || !life.unlock.forget(for: link)
                    if !passwordDeleteFailed { passwordLink = nil; vault.revision += 1 }
                }), zoom: .system)
    }

    private func cardRow(_ card: SavedCard) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Glyph(.card, size: 22).foregroundStyle(Palette.fg).frame(width: Metrics.Settings.rowTile)
                .accessibilityHidden(true)
            SettingsRowWords(title: card.displayName, detail: card.face.expires, isFlagged: false)
                .privacySensitive()
                .frame(maxWidth: .infinity, alignment: .leading)
            deleteKey("Delete \(card.displayName)") { confirmDelete(card) }
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func confirmDelete(_ card: SavedCard) {
        door.open(
            .confirm(
                .init(
                    title: "Delete this card?",
                    message: "\(card.displayName). Life can’t pay with it until you add it again.",
                    action: "Delete", isDestructive: true
                ) {
                    guard vault.savedCards.delete(card) else { storeError = "Couldn’t delete this card."; return }
                    vault.revision += 1
                }), zoom: .system)
    }

    private func row(_ login: SavedLogin) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            ProductTile(product: KnownProduct(host: login.origin.host), name: login.origin.text)
                .privacySensitive()
            SettingsRowWords(title: login.origin.text, detail: login.account, isFlagged: false)
                .privacySensitive()
                .frame(maxWidth: .infinity, alignment: .leading)
            deleteKey("Delete the login for \(login.origin.text)") { confirmDelete(login) }
        }
        .frame(minHeight: Metrics.Settings.row)
    }

    private func show() {
        Task {
            guard await LifeStore.authenticateDeviceOwner(reason: "See your saved logins") else { return }
            refreshVault(reveal: true)
        }
    }

    private func confirmDelete(_ login: SavedLogin) {
        door.open(
            .confirm(
                .init(
                    title: "Delete this login?", message: "\(login.account) on \(login.origin.text)", action: "Delete",
                    isDestructive: true
                ) {
                    guard vault.savedLogins.delete(login) else { storeError = "Couldn’t delete this login."; return }
                    vault.revision += 1
                }), zoom: .system)
    }
}

/// One plate for each login, four at most, saying nothing of whose it is.
private struct LockedLogins: View {
    let count: Int

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(0..<min(4, count), id: \.self) { index in
                HStack(spacing: Metrics.Spacing.m) {
                    Glyph(.key, size: Metrics.Settings.nameMark).foregroundStyle(Palette.fg)
                    Capsule().fill(Palette.frame)
                        .frame(
                            width: Metrics.Settings.loginPlates * (index == 1 ? 0.37 : 0.53),
                            height: Metrics.Settings.loginPlateLine)
                    Spacer(minLength: Metrics.Spacing.zero)
                }
                .padding(.horizontal, Metrics.Spacing.content)
                .frame(height: Metrics.tapTarget)
                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Spacing.content, style: .continuous))
            }
        }
        .frame(maxWidth: Metrics.Settings.loginPlates)
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    // This phone's own saved logins never show in a preview: the simulator has none.
    #Preview("Your Vault, empty, unknown 1Password") { PrivacyPreview { VaultPage() } }
    #Preview("Saved logins, locked") {
        VStack(spacing: Metrics.Spacing.xl) {
            LockedLogins(count: 1)
            LockedLogins(count: 2)
            LockedLogins(count: 9)
        }
        .padding(Metrics.gutter).background(Palette.bg)
    }
#endif
