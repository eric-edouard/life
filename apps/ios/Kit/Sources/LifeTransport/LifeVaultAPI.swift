import LifeWire

/// Vault logins, saved codes, 1Password, site sign-in, retained browser sessions and checkout browser turns.
public protocol LifeVaultAPI: Sendable {
    /// His card's sign-in form (`POST /sign-in`): what the site showed.
    func signIn(_ form: SiteSignIn.Form, for target: PairingTarget) async throws -> SiteSignIn.Answer
    /// The one-use code a sign-in waits on (`POST /sign-in/code`): what the site showed.
    func enterSignInCode(_ code: SiteSignIn.Code, for target: PairingTarget) async throws -> SiteSignIn.Answer
    /// Owner-confirmed bound 1Password OTP for an active code challenge (`POST /sign-in/code/1password`).
    func enterOnePasswordCode(_ request: SiteSignIn.OnePasswordCodeRequest, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// One-attempt owner approval for a post-submit redirect or uncertain account handoff (`POST /sign-in/approve`).
    func approveSignIn(_ request: SiteSignIn.ApproveRequest, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// One look or action on an active browser turn (`POST /browser-turn`): its view, or what the step came to.
    func browserTurn(_ look: BrowserTurn.LookRequest, for target: PairingTarget) async throws -> BrowserTurn.Answer
    /// A handed-over page as it moves (`GET /browser-turn/stream`), until it is over or the caller's task is.
    func streamBrowserTurn(
        ref: String, cardVersion: String, viewport: BrowserTurn.Viewport?, for target: PairingTarget,
        hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws
    /// Saved logins matching an open sign-in card (`POST /sign-in/matches`).
    func signInMatches(_ request: SiteSignIn.MatchesRequest, for target: PairingTarget) async throws
        -> SiteSignIn.MatchesAnswer
    /// Sign in with one matched 1Password login (`POST /sign-in/1password`).
    func signInWithOnePassword(_ request: SiteSignIn.OnePasswordSignIn, for target: PairingTarget) async throws
        -> SiteSignIn.Answer
    /// Encrypted login and card copies for this pairing only.
    func readVaultItems(for target: PairingTarget) async throws -> CodeSaves?
    func replaceVaultItems(_ replace: CodeSaves.Replace, for target: PairingTarget) async throws
    func readCodeSaves(for target: PairingTarget) async throws -> CodeSaves?
    func changeCodeSaves(_ change: CodeSaves.Change, for target: PairingTarget) async throws
    /// Settings → Privacy → Saved logins 1Password status (`GET /vault/1password`).
    func readOnePasswordStatus() async throws -> VaultOnePassword.Status
    /// Connect a 1Password service account token (`POST /vault/1password/connect`).
    func connectOnePassword(_ connect: VaultOnePassword.Connect) async throws -> VaultOnePassword.Status
    /// Disconnect 1Password (`POST /vault/1password/disconnect`).
    func disconnectOnePassword() async throws -> VaultOnePassword.Status
    /// Turn "Sign in without asking" on or off (`POST /vault/1password/auto-sign-in`).
    func setOnePasswordAutoSignIn(_ change: VaultOnePassword.AutoSignIn) async throws -> VaultOnePassword.Status
    /// Explicitly opted-in retained browser sessions on his computer (`GET /sign-in/sessions`).
    func readRetainedSessions() async throws -> [SiteSignIn.RetainedSession]
    /// Signs out and deletes a retained browser session (`POST /sign-in/sessions/revoke`).
    func revokeRetainedSession(id: String) async throws -> SiteSignIn.RevokeSessionOutcome
    /// Types his card into the card's open checkout browser (`POST /browser-turn/card`, phone over Mac link only).
    func fillBrowserTurnCard(_ write: BrowserTurn.CardWrite, for target: PairingTarget) async throws
        -> Set<BrowserTurn.CardPart.Kind>
    /// Exports the card's current public checkout URL and sanitized guest cookies (`POST /browser-turn/handoff`, phone
    /// over Mac link only).
    func handoffBrowserTurn(ref: String, cardVersion: String, for target: PairingTarget) async throws
        -> BrowserTurn.Handoff
    /// Approves one verified guest purchase (`POST /purchase`, phone over Mac link only).
    func purchase(_ approval: PurchaseApproval, browser: String, for target: PairingTarget) async throws
        -> PurchaseApproval.Outcome
}
