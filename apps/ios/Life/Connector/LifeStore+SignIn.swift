import LifeTransport
import LifeWire
import LifeUI
import Foundation
import MacLink
import UIKit

extension LifeStore {
    // MARK: Sign-in

    /// His card's sign-in form (`POST /sign-in`), to the Life it was opened for (`life`) and no other: what the site
    /// showed. Signed in, Life has answered the card itself: the cards are read again. A password he typed (`isTyped`,
    /// never a saved login's) is kept in memory for the toast's Save, until a failure, Start over or a deadline.
    func signIn(
        _ form: SiteSignIn.Form, need: RequestForOwner.Need, isTyped: Bool, for life: PairedLife
    ) async throws -> SiteSignIn.Answer {
        let typed =
            isTyped
            ? SavedLogins.Typed(
                ref: form.ref, url: need.signInURL, account: form.account ?? need.signInAccount,
                password: form.password)
            : nil
        if let deadline = vault.savedLogins.startSignIn(typed, now: now()) { dropPendingLogin(at: deadline) }
        return try await signInStep(ref: form.ref, for: life) { try await $0.signIn(form, for: life.target) }
    }

    /// The one-use code a sign-in waits on (`POST /sign-in/code`), to the same Life: what the site showed.
    func enterSignInCode(_ code: SiteSignIn.Code, for life: PairedLife) async throws -> SiteSignIn.Answer {
        try await signInStep(ref: code.ref, for: life) { try await $0.enterSignInCode(code, for: life.target) }
    }

    /// Owner-confirmed bound 1Password OTP (`POST /sign-in/code/1password`), to the same Life.
    func enterOnePasswordCode(
        _ request: SiteSignIn.OnePasswordCodeRequest, for life: PairedLife
    ) async throws -> SiteSignIn.Answer {
        try await signInStep(ref: request.ref, for: life) {
            try await $0.enterOnePasswordCode(request, for: life.target)
        }
    }

    /// One-attempt owner approval for a redirect or uncertain account handoff (`POST /sign-in/approve`).
    func approveSignIn(_ request: SiteSignIn.ApproveRequest, for life: PairedLife) async throws -> SiteSignIn.Answer {
        try await signInStep(ref: request.ref, for: life) { try await $0.approveSignIn(request, for: life.target) }
    }

    /// One look or action on an active browser turn (`POST /browser-turn`), to the same Life.
    func browserTurn(_ look: BrowserTurn.LookRequest, for life: PairedLife) async throws -> BrowserTurn.Answer {
        let answer: BrowserTurn.Answer
        do {
            guard life.generation == parties.generation.current else { throw MCPError.notPaired }
            let awake = Awake()
            awake.id = UIApplication.shared.beginBackgroundTask(withName: "browser-turn") { awake.end() }
            defer { awake.end() }
            answer = try await api.browserTurn(look, for: life.target)
        } catch {
            if BrowserTurn.endsTurn(MCPError.of(error)) { vault.savedLogins.drop() }
            throw error
        }
        switch answer.outcome {
        case .signedIn:
            offerToSaveLogin(ref: look.ref)
            await refreshItems()
        case .waiting, .approvalNeeded, .codeNeeded, .solved: break
        case .closed, .timedOut, .failed, .unknown: vault.savedLogins.drop()
        }
        return answer
    }

    /// The handed-over page as it moves (`GET /browser-turn/stream`), from the same Life.
    func streamBrowserTurn(
        of card: RequestForOwner, viewport: BrowserTurn.Viewport, for life: PairedLife,
        hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws {
        guard life.generation == parties.generation.current else { throw MCPError.notPaired }
        try await api.streamBrowserTurn(
            ref: card.ref, cardVersion: card.cardVersion, viewport: viewport, for: life.target, hear: hear)
    }

    /// Fills payment-card parts into a handed-over browser page (`POST /browser-turn/card`), over the Mac link alone.
    func fillBrowserTurnCard(_ write: BrowserTurn.CardWrite, for life: PairedLife) async -> BrowserTurn.CardFillOutcome
    {
        guard life.generation == parties.generation.current else { return .failed(MCPError.notPaired.reason) }
        do {
            return .filled(try await api.fillBrowserTurnCard(write, for: life.target))
        } catch {
            return .failed(MCPError.of(error).reason)
        }
    }

    /// Exports the card's current public checkout URL and sanitized guest cookies (`POST /browser-turn/handoff`), over
    /// the Mac link alone.
    func handoffBrowserTurn(of card: RequestForOwner, for life: PairedLife) async throws -> BrowserTurn.Handoff {
        guard life.generation == parties.generation.current else { throw MCPError.notPaired }
        return try await api.handoffBrowserTurn(ref: card.ref, cardVersion: card.cardVersion, for: life.target)
    }

    /// Saved logins matching an open sign-in card (`POST /sign-in/matches`), bound to `life`. Never cached on disk.
    func signInMatches(_ request: SiteSignIn.MatchesRequest, for life: PairedLife) async throws
        -> SiteSignIn.MatchesAnswer
    {
        guard life.generation == parties.generation.current else { throw MCPError.notPaired }
        return try await api.signInMatches(request, for: life.target)
    }

    /// Sign in with one matched 1Password login (`POST /sign-in/1password`), bound to `life`.
    func signInWithOnePassword(_ request: SiteSignIn.OnePasswordSignIn, for life: PairedLife) async throws
        -> SiteSignIn.Answer
    {
        vault.savedLogins.startSignIn(nil, now: now())
        return try await signInStep(ref: request.ref, for: life) {
            try await $0.signInWithOnePassword(request, for: life.target)
        }
    }

    /// Settings → Privacy → Saved logins 1Password status (`GET /vault/1password`). Never in `read_settings`.
    func readOnePasswordStatus() async throws -> VaultOnePassword.Status {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.readOnePasswordStatus()
    }

    /// Connects a 1Password service account token (`POST /vault/1password/connect`).
    func connectOnePassword(token: String) async throws -> VaultOnePassword.Status {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.connectOnePassword(VaultOnePassword.Connect(token: token))
    }

    /// "Sign in without asking".
    func setOnePasswordAutoSignIn(_ enabled: Bool) async throws -> VaultOnePassword.Status {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.setOnePasswordAutoSignIn(VaultOnePassword.AutoSignIn(enabled: enabled))
    }

    /// Disconnects 1Password (`POST /vault/1password/disconnect`).
    func disconnectOnePassword() async throws -> VaultOnePassword.Status {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.disconnectOnePassword()
    }

    /// Explicitly opted-in retained browser sessions on his computer (`GET /sign-in/sessions`).
    func readRetainedSessions() async throws -> [SiteSignIn.RetainedSession] {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.readRetainedSessions()
    }

    /// Signs out and deletes a retained browser session (`POST /sign-in/sessions/revoke`).
    func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome {
        if let why = whyOutOfReach { throw MCPError.failed(why) }
        return try await api.revokeRetainedSession(id: id)
    }

    /// Start over on the code step: the typed login waiting on Save goes.
    func dropPendingLogin() { vault.savedLogins.drop() }

    /// One step, kept running while he leaves the app (to read a code elsewhere), refused once another pairing began.
    /// A code or a CAPTCHA asked keeps a typed login waiting, and so does a look at one (`isLook`) the connection dropped;
    /// signed in offers to save it; anything else drops it.
    private func signInStep(
        ref: String, for life: PairedLife,
        _ call: (any LifeAPI) async throws -> SiteSignIn.Answer
    ) async throws -> SiteSignIn.Answer {
        let answer: SiteSignIn.Answer
        do {
            guard life.generation == parties.generation.current else { throw MCPError.notPaired }
            let awake = Awake()
            awake.id = UIApplication.shared.beginBackgroundTask(withName: "sign-in") { awake.end() }
            defer { awake.end() }
            answer = try await call(api)
        } catch {
            vault.savedLogins.drop()
            throw error
        }
        switch answer.outcome {
        case .signedIn:
            offerToSaveLogin(ref: ref)
            await refreshItems()
        case .approvalNeeded, .captchaNeeded, .codeNeeded: break
        case .failed, .unknown: vault.savedLogins.drop()
        }
        return answer
    }

    /// "Signed in to <site>", with Save or Update when he typed a login this phone can keep. The action captures only
    /// the store: `Toasts.arrival` keeps the last toast after it goes.
    private func offerToSaveLogin(ref: String) {
        guard let offer = vault.savedLogins.offer(ref: ref, now: now()) else { return }
        dropPendingLogin(at: now().addingTimeInterval(SavedLogins.offeredFor))
        let action = offer.action.map { kind in
            Toast.Action(label: kind == .update ? "Update login" : "Save login") { [weak self] in
                Task { await self?.savePendingLogin(ref: ref) }
            }
        }
        toasts.post(
            Toast(mark: .tick, isDone: true, title: "Signed in to \(offer.site)", action: action),
            about: .loginSaveOffer, stay: .seconds(SavedLogins.offeredFor))
    }

    private func savePendingLogin(ref: String) async {
        let isSaved = await vault.savedLogins.savePending(
            ref: ref, reason: "Update the login saved on this \(DestinationCopy.phone)", now: now())
        if isSaved { vault.additions += 1 }
        toasts.post(
            Toast(mark: isSaved ? .tick : .close, isDone: isSaved, title: isSaved ? "Login saved" : "Login not saved"),
            about: .loginSaveOffer, stay: .seconds(3.5))
    }

    /// Drops the waiting login once `deadline` passes, unless a later sign-in has replaced it.
    private func dropPendingLogin(at deadline: Date) {
        let wait = max(0, deadline.timeIntervalSince(now()))
        Task { [weak self] in
            do { try await Task.sleep(for: .seconds(wait)) } catch { return }
            guard let self else { return }
            vault.savedLogins.dropExpired(now: now())
        }
    }
}
