import LifeThreadState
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
    @State private var method = InlineFaceID.Method.passcode
    @State private var status: VaultOnePassword.Status?
    @State private var isReading = true
    /// The paired computer's password is kept here: its one row, to delete it.
    @State private var isPasswordKept = false
    @State private var importStatusLine: String?
    @State private var retainedSessions: [SiteSignIn.RetainedSession] = []
    @State private var sessionsReadError: String?
    @State private var revokeStatusLine: String?

    var body: some View {
        let count = shown?.count ?? life.savedLogins.list().count
        SettingsPageScaffold(title: "Saved logins", question: "Which sign-ins can Life use?", ask: .security) {
            if isPasswordKept { passwordRow }
            // "None yet" would deny the password shown right above it.
            if count == 0, !isPasswordKept {
                Text("None yet. When a card asks you to sign in, tap Save login there.")
                    .font(.titleLight).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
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
            Button("Import logins") {
                importStatusLine = nil
                openLoginImportPicker(
                    door: door,
                    onError: { importStatusLine = $0 },
                    onComplete: { outcome in
                        let summary = loginImportSummary(outcome, device: DestinationCopy.device)
                        importStatusLine = "\(summary.title). \(summary.detail)"
                        if shown != nil { shown = life.savedLogins.list() }
                    })
            }
            .buttonStyle(.pill(.quiet))
            .padding(.top, Metrics.Spacing.s)
            if let importStatusLine {
                SettingsNoteLine(text: importStatusLine)
            }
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
                    door.open(.privacySheet(.onePassword), zoom: .from($0))
                }
            )
            .padding(.top, Metrics.Spacing.l)
        }
        .task { method = await LifeStore.ownerCheckMethod() }
        // Read again once its sheet is gone: he may have connected it there.
        .task(id: door.isSettingsUncovered) { if door.isSettingsUncovered { await read() } }
        .onAppear { isPasswordKept = life.isMacPasswordKept }
        .onDisappear { shown = nil }
    }

    private var showWords: String {
        switch method {
        case .faceID: "Show with Face ID"
        case .touchID: "Show with Touch ID"
        case .opticID: "Show with Optic ID"
        case .passcode: "Show with your passcode"
        }
    }

    private var onePassword: String {
        guard let status else { return isReading ? "Asking your computer" : "Unknown" }
        return status.connected ? "Connected. Life asks before it uses a login" : "Not connected"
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
        Button(action: action) {
            Glyph(.close, size: Metrics.Spacing.l).foregroundStyle(Palette.muted)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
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
            Motion.animate { shown = life.savedLogins.list() }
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
    #Preview("Saved logins, none, unknown 1Password") { PrivacyPreview { SavedLoginsPage() } }
    #Preview("Saved logins, locked") {
        VStack(spacing: Metrics.Spacing.xl) {
            LockedLogins(count: 1)
            LockedLogins(count: 2)
            LockedLogins(count: 9)
        }
        .padding(Metrics.gutter).background(Palette.bg)
    }
#endif
