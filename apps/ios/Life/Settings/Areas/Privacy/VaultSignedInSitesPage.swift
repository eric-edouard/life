import LifeActions
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI

/// Websites kept signed in on the owner's computer (`GET /sign-in/sessions`, `POST /sign-in/sessions/revoke`).
/// Always accessible, sorted last-used-first, with height-holding sign-out receipts and lost-answer re-checks.
struct VaultSignedInSitesPage: View {
    private enum RowState: Equatable {
        case signingOut
        case revoking
        case signedOut
        case failed(String)
        case lostAnswer
    }

    @Environment(VaultSummary.self) private var summary
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeReachability.self) private var reachability
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var retry = 0
    @State private var rowStates: [String: RowState] = [:]
    @State private var displayed: [SiteSignIn.RetainedSession]?

    private var isComputerAway: Bool {
        reachability.isOutOfReach || summary.retainedSessions.isFailed
    }

    private var sessions: [SiteSignIn.RetainedSession] {
        displayed ?? sorted(summary.retainedSessions.value ?? [])
    }

    var body: some View {
        SettingsPageScaffold(
            title: "Signed-in sites",
            question: "Websites kept signed in on your computer.",
            ask: .security
        ) {
            Text(
                "Agents with full access can open pages and save files on these sites without asking you again. They can’t click or type there."
            )
            .font(.body15)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.bottom, Metrics.Spacing.m)

            if summary.retainedSessions == .unread && displayed == nil {
                EmptyView()
            } else if summary.retainedSessions == .failed(last: nil, at: nil) && displayed == nil {
                Text("Life couldn’t check which sites are signed in.")
                    .font(.body15)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Try again") { retry += 1 }
                    .buttonStyle(.pill(.quiet, size: .row))
                    .padding(.top, Metrics.Spacing.m)
            } else if sessions.isEmpty {
                Text("None. When you sign in for an agent, you can turn on Stay signed in on your computer.")
                    .font(.body15)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    ForEach(Array(sessions.enumerated()), id: \.element.id) { index, session in
                        sessionRow(session, index: index)
                    }
                }
                if isComputerAway, let at = summary.retainedSessions.at {
                    VaultLastKnownLine(date: at)
                }
                Text(
                    "Signing out deletes the session from your computer. The website may still list it under your account there."
                )
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, Metrics.Spacing.m)
            }
        }
        .privacySensitive()
        .opacity(scenePhase == .active ? 1 : 0)
        .accessibilityHidden(scenePhase != .active)
        .animation(nil, value: scenePhase)
        .task(id: scenePhase == .active ? retry : nil) {
            if scenePhase == .active { await load() }
        }
        .onChange(of: settingsActions.pairedLife) {
            rowStates = [:]
            displayed = nil
            retry += 1
        }
    }

    private func sessionRow(_ session: SiteSignIn.RetainedSession, index: Int) -> some View {
        let state = rowStates[session.id]
        let isRevoking = session.state == "revoking" || state == .revoking
        let isSignedOut = state == .signedOut
        let isBusy = state == .signingOut || state == .lostAnswer
        let detail: String
        let isFlagged: Bool
        if isRevoking {
            detail = "Signing out when its browser closes"
            isFlagged = false
        } else if isSignedOut {
            detail = "Signed out"
            isFlagged = false
        } else if case .failed(let message) = state {
            detail = message
            isFlagged = true
        } else if state == .lostAnswer {
            detail = "Life couldn’t tell if it signed out."
            isFlagged = true
        } else if let date = session.lastUsedDate {
            detail = "\(session.account), last used \(VaultCopy.dayMonth(date))"
            isFlagged = false
        } else {
            detail = session.account
            isFlagged = false
        }

        return VaultHeldRow(holdsHeight: isSignedOut || isRevoking) {
            let layout =
                dynamicTypeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
            layout {
                HStack(spacing: Metrics.Spacing.m) {
                    VaultLetterTile(site: session.siteLabel)
                    SettingsRowWords(title: session.siteLabel, detail: detail, isFlagged: isFlagged)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !isSignedOut && !isRevoking {
                    Button(state == .signingOut ? "Signing out" : "Sign out") {
                        confirmSignOut(session)
                    }
                    .buttonStyle(
                        .pill(
                            .quiet, size: .compact, isBusy: state == .signingOut,
                            busyStatus: state == .signingOut ? "Signing out" : nil, isCompactWidth: true)
                    )
                    .disabled(isComputerAway || isBusy)
                    .accessibilityLabel("Sign out of \(session.siteLabel)")
                }
            }
            .padding(.vertical, Metrics.Spacing.s)
            .opacity(isSignedOut ? Metrics.Opacity.dim : 1)
        }
        .stands(as: "vault.sites.row.\(index)")
    }

    private func load() async {
        let pairing = settingsActions.pairedLife
        await summary.refreshComputer()
        guard !Task.isCancelled, settingsActions.pairedLife == pairing else { return }
        if let fresh = summary.retainedSessions.value {
            let ordered = sorted(fresh)
            if displayed == nil {
                displayed = ordered
            } else {
                // Keep signed-out rows holding their room until the page is reopened; refresh live states.
                let freshByID = Dictionary(uniqueKeysWithValues: ordered.map { ($0.id, $0) })
                let merged = (displayed ?? []).compactMap { existing -> SiteSignIn.RetainedSession? in
                    if let updated = freshByID[existing.id] { return updated }
                    return rowStates[existing.id] == .signedOut ? existing : nil
                }
                let mergedIDs = Set(merged.map(\.id))
                let added = ordered.filter { !mergedIDs.contains($0.id) }
                displayed = added + merged
            }
        }
    }

    private func confirmSignOut(_ session: SiteSignIn.RetainedSession) {
        let pairing = settingsActions.pairedLife
        Haptics.play(.warning)
        door.open(
            .confirm(
                .init(
                    title: "Sign out on your computer?",
                    message: "\(session.account) on \(session.siteLabel)",
                    action: "Sign out",
                    isDestructive: true
                ) {
                    Task { await signOut(session, pairing: pairing) }
                }
            ),
            zoom: .system
        )
    }

    private func signOut(_ session: SiteSignIn.RetainedSession, pairing: PairedLife?) async {
        guard let pairing, settingsActions.pairedLife == pairing else { return }
        rowStates[session.id] = .signingOut
        do {
            let outcome = try await settingsActions.revokeRetainedSession(id: session.id)
            guard settingsActions.pairedLife == pairing else { return }
            withAnimation(reduceMotion ? nil : Motion.standard) {
                rowStates[session.id] = outcome == .pending ? .revoking : .signedOut
            }
            await summary.refreshComputer()
        } catch {
            guard settingsActions.pairedLife == pairing else { return }
            let mcp = MCPError.of(error)
            if mcp == .timedOut || mcp == .streamDropped || mcp == .unreachable {
                rowStates[session.id] = .lostAnswer
                await summary.refreshComputer()
                guard settingsActions.pairedLife == pairing else { return }
                if let latest = summary.retainedSessions.value {
                    if !latest.contains(where: { $0.id == session.id }) {
                        rowStates[session.id] = .signedOut
                    } else if latest.first(where: { $0.id == session.id })?.state == "revoking" {
                        rowStates[session.id] = .revoking
                    } else {
                        rowStates[session.id] = .failed("Life couldn’t tell if it signed out.")
                    }
                }
            } else {
                rowStates[session.id] = .failed("Couldn’t sign out. Try again.")
            }
        }
    }

    private func sorted(_ list: [SiteSignIn.RetainedSession]) -> [SiteSignIn.RetainedSession] {
        list.sorted { lhs, rhs in
            let lDate = lhs.lastUsedDate ?? .distantPast
            let rDate = rhs.lastUsedDate ?? .distantPast
            if lDate != rDate { return lDate > rDate }
            return lhs.siteLabel.localizedCaseInsensitiveCompare(rhs.siteLabel) == .orderedAscending
        }
    }
}
