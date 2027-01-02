import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Every Google account Life uses: what each one gives, the one to sign in to again, and one more.
struct GoogleAccountsPage: View {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    @State private var shown: GoogleAccounts?
    @State private var failure: String?

    var body: some View {
        GoogleAccountsLook(
            shown: shown, failure: failure, retry: retry,
            signIn: { address, source in
                door.open(
                    .settings(.setupStep(.init(id: "google", asksAgain: true, googleAddress: address))),
                    zoom: .from(source))
            },
            open: { account, source in door.openSettings(.privacy(.googleAccount(account)), zoom: .from(source)) }
        )
        // Read again once a sign-in's sheet or an account's page is gone.
        .task(id: door.isSettingsUncovered) { if door.isSettingsUncovered { await read() } }
    }

    private func retry() { Task { await read() } }

    private func read() async {
        failure = nil
        do { shown = try await settingsActions.readGoogleAccounts() } catch is CancellationError {
            return
        } catch {
            let error = MCPError.of(error)
            if error != .cancelled { failure = error.reason }
        }
    }
}

private struct GoogleAccountsLook: View {
    let shown: GoogleAccounts?
    let failure: String?
    let retry: () -> Void
    /// An empty address asks for one more.
    let signIn: (_ address: String, _ zoomFrom: String) -> Void
    let open: (_ account: GoogleAccount, _ zoomFrom: String) -> Void
    @State private var zoomScope = UUID()
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        SettingsPageScaffold(title: "Google accounts", question: "Which accounts does Life use?", ask: .privacy) {
            if let shown {
                if shown.accounts.isEmpty {
                    Text("None yet.").font(.titleLight).foregroundStyle(Palette.muted)
                }
                ForEach(shown.accounts, content: row)
            } else if failure == nil {
                Spinner().frame(maxWidth: .infinity)
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
                Button("Try again", action: retry).buttonStyle(.pill(.quiet)).padding(.top, Metrics.Spacing.m)
            } else if let shown {
                let source = zoomID(zoomScope, "add")
                Button(shown.accounts.isEmpty ? "Add an account" : "Add another") { signIn("", source) }
                    .buttonStyle(.pill(shown.accounts.isEmpty ? .filled : .quiet))
                    .pageZoomSource(source)
                    .padding(.top, Metrics.Spacing.l)
                    .accessibilityIdentifier("google.add")
            }
        }
    }

    @ViewBuilder private func row(_ account: GoogleAccount) -> some View {
        if account.needsSignIn {
            let source = zoomID(zoomScope, account.address)
            let layout =
                size.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                Button {
                    open(account, source)
                } label: {
                    SettingsRowWords(title: account.address, detail: account.line, isFlagged: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .frame(minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                }
                .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                Button("Sign in") { signIn(account.address, source) }
                    .buttonStyle(.pill(.filled, size: .compact)).fixedSize()
                    .accessibilityLabel("Sign in to \(account.address)")
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .pageZoomSource(source)
        } else {
            SettingsRowButton(
                title: account.address, detail: account.line, id: "google.account.\(account.address)",
                zooming: { open(account, $0) })
        }
    }
}

/// One Google account: what Life does with it, and the way to take it away.
struct GoogleAccountPage: View {
    let account: GoogleAccount
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(OutsideThreadDoor.self) private var door
    /// As read again after a sign-in from here.
    @State private var latest: GoogleAccount?
    @State private var isRemoving = false
    @State private var isRemoved = false
    @State private var failure: String?
    @State private var zoomScope = UUID()

    var body: some View {
        let now = latest ?? account
        SettingsPageScaffold(
            title: isRemoved ? "\(account.address) is removed" : account.address,
            question: isRemoved ? "What Life already remembers stays." : now.about, ask: .privacy
        ) {
            if !isRemoved {
                VStack(spacing: Metrics.Spacing.s) {
                    if now.needsSignIn {
                        let source = zoomID(zoomScope, "signIn")
                        Button("Sign in") {
                            door.open(
                                .settings(
                                    .setupStep(.init(id: "google", asksAgain: true, googleAddress: account.address))),
                                zoom: .from(source))
                        }
                        .buttonStyle(.pill(.filled))
                        .pageZoomSource(source)
                    }
                    Button("Remove", action: confirm)
                        .buttonStyle(.pill(.quiet, isBusy: isRemoving))
                        .accessibilityIdentifier("google.remove")
                    SettingsFailure(text: failure)
                }
                .disabled(isRemoving)
            }
        }
        .task(id: door.isSettingsUncovered) {
            guard door.isSettingsUncovered, !isRemoved, !isRemoving else { return }
            // Unread, the page stays as the list showed it.
            do {
                latest = try await settingsActions.readGoogleAccounts().accounts.first { $0.address == account.address }
                // Gone from the list: it was removed elsewhere.
                isRemoved = latest == nil
            } catch { return }
        }
    }

    private func confirm() {
        door.open(
            .confirm(
                .init(
                    title: "Remove \(account.address)?",
                    message: """
                        \((latest ?? account).removal)

                        What Life already remembers stays. Nothing changes in your Google account.
                        """,
                    action: "Remove", isDestructive: true, cancel: UICopy.keep
                ) { remove() }), zoom: .system)
    }

    private func remove() {
        guard !isRemoving else { return }
        (isRemoving, failure) = (true, nil)
        Task {
            do {
                try await settingsActions.removeGoogleAccount(account.address)
                Motion.animate { isRemoved = true }
            } catch {
                failure = MCPError.of(error).reason
            }
            isRemoving = false
        }
    }
}

#if DEBUG
    extension GoogleAccountsLook {
        fileprivate static func sample(_ accounts: [GoogleAccount]?, failure: String? = nil) -> some View {
            PrivacyPreview {
                GoogleAccountsLook(
                    shown: accounts.map { GoogleAccounts(accounts: $0, summary: "") }, failure: failure,
                    retry: { /* made up */  }, signIn: { _, _ in /* made up */ }, open: { _, _ in /* made up */ })
            }
        }
    }

    extension GoogleAccount {
        fileprivate static let home = GoogleAccount(
            address: "nora@home.example", line: "Mail, calendar, tasks, contacts",
            about: "Life uses its mail, calendar, tasks and contacts, and can send mail from it when you approve.",
            removal: "Life stops reading it and can’t send from it.")
        fileprivate static let studio = GoogleAccount(
            address: "nora@studio.example", line: "Signed out. Life can’t read it.",
            about: "Google signed Life out. Sign in again so Life can read it and send from it.",
            needsSignIn: true, removal: "Life stops reading it and can’t send from it.")
        fileprivate static let long = GoogleAccount(
            address: "nora.whittaker-lindqvist@accounting.northern-studio.example", line: "Mail, contacts",
            about: "Life uses its mail and contacts, and can send mail from it when you approve.",
            removal: "Life stops reading it and can’t send from it.")
    }

    #Preview("Google accounts") { GoogleAccountsLook.sample([.home, .studio]) }
    #Preview("Google accounts, long, dark, large") {
        GoogleAccountsLook.sample([.long, .studio]).dynamicTypeSize(.accessibility3).preferredColorScheme(.dark)
    }
    #Preview("Google accounts, none") { GoogleAccountsLook.sample([]) }
    #Preview("Google accounts, unread") {
        GoogleAccountsLook.sample(nil, failure: "Life couldn’t check your Google accounts. Try again.")
    }
    #Preview("Google accounts, reading") { GoogleAccountsLook.sample(nil) }
    #Preview("Google account") { PrivacyPreview { GoogleAccountPage(account: .home) } }
    #Preview("Google account, signed out") { PrivacyPreview { GoogleAccountPage(account: .studio) } }
#endif
