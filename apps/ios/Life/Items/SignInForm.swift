import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// One saved login a sign-in card offers beside its form, unranked: a 1Password match (Vault 3a) or one saved on this
/// phone (Vault 3b).
enum SignInPick: Identifiable, Equatable {
    case onePassword(SiteSignIn.Match)
    case phone(SavedLogin)

    var id: String {
        switch self {
        case .onePassword(let match): match.id
        case .phone(let login): "phone:\(login.id)"
        }
    }

    var label: String {
        switch self {
        case .onePassword(let match): match.buttonLabel
        case .phone(let login): login.buttonLabel
        }
    }

    /// The 1Password matches, then this phone's.
    static func all(_ matches: [SiteSignIn.Match], _ saved: [SavedLogin]) -> [SignInPick] {
        matches.map(SignInPick.onePassword) + saved.map(SignInPick.phone)
    }
}

/// A sign-in card's own form (his ruling D1 of 17 Dec 2026) and saved logins (Vault 3a of 18 Dec, 3b of 19 Dec 2026):
/// matching 1Password logins and logins saved on this phone sit above the manual account and password fields
/// (AutoFill fills both), then the site's CAPTCHA if it shows one, for him to solve (his "Allow, on the card" of 31 Dec
/// 2026), and a one-use code if it asks one. All go to his computer alone, which signs in on the
/// card's site and keeps nothing; the form forgets passwords and codes the moment they are sent and when it leaves the
/// screen. A password he typed waits in `LifeStore` only for the toast's Save. The site's or 1Password's
/// words after a try show under it; signed in, Life answers the card itself.
struct SignInForm: View {
    let requestForOwner: RequestForOwner
    let need: RequestForOwner.Need
    var matches: [SiteSignIn.Match] = []
    var saved: [SavedLogin] = []
    var matchesError: String? = nil
    var isLoadingMatches = false
    var initialMatch: SignInPick? = nil
    /// An already-waiting code or CAPTCHA session on this card (for example from automatic sign-in).
    var waiting: SiteSignIn.Answer? = nil
    /// Explicit opt-in to keep the browser session on his computer until signed out in Settings (default off).
    @Binding var staySignedIn: Bool
    var onRefreshMatches: (() -> Void)? = nil
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(OutsideThreadDoor.self) private var door

    @State private var flow: SiteSignIn.Flow = SiteSignIn.Flow()
    @State private var browserTurn: BrowserTurn.Flow = BrowserTurn.Flow()
    @State private var didApplyWaiting = false
    @State private var account: String?
    @State private var password: String = ""
    @State private var code: String = ""
    /// The Life the form was opened for: every step goes there or nowhere.
    @State private var paired: PairedLife?
    @FocusState private var focus: SiteSignIn.FlowStep?

    /// A step has faded in (`Motion.fade`, 0.3 s).
    private static let settlesAfter: Duration = .milliseconds(350)

    private var site: String { need.signInSite ?? "the site" }
    private var accountText: Binding<String> {
        Binding(get: { account ?? need.signInAccount ?? "" }, set: { account = $0 })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if flow.isDone {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.tick, size: 14).accessibilityHidden(true)
                    Text("Signed in to \(site)")
                }
                .font(.line).foregroundStyle(Palette.ok)
            } else {
                switch flow.step {
                case .login: login
                case .approval: approvalStep
                case .captcha: captchaStep
                case .code: codeStep
                }
                if let said = flow.said ?? (flow.step == .captcha ? browserTurn.said : nil) {
                    Text(said).font(.line).foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.signInSaid(requestForOwner.ref))
                }
                Text(caption)
                    .font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        // While he types, the form's button stays above the keyboard; a CAPTCHA stays whole above the field.
        .isEditedDraft(focus != nil || (flow.step == .captcha && !flow.isDone))
        .onAppear {
            // Once: back from another tab (a code read elsewhere), what he typed and where he was stay.
            if paired == nil { paired = life.pairedLife }
            if !didApplyWaiting, let waiting, flow.step == .login, !flow.isBusy, !flow.isDone {
                didApplyWaiting = true
                flow.finish(answer: waiting, from: .login)
            } else if flow.beginOnAppear(initialMatchID: initialMatch?.id) != nil, let initialMatch {
                signIn(with: initialMatch)
            }
        }
        .onChange(of: waiting) {
            if !didApplyWaiting, let waiting, flow.step == .login, !flow.isBusy, !flow.isDone {
                didApplyWaiting = true
                flow.finish(answer: waiting, from: .login)
            }
        }
        .task(id: flow.step) { await focusOnceSettled() }
        .onDisappear { (password, code) = ("", "") }
    }

    @ViewBuilder private var login: some View {
        let picks: [SignInPick] = SignInPick.all(matches, saved)
        let hasTypedPassword: Bool = !password.isEmpty
        if !picks.isEmpty {
            let pickFill: PillStyle.Kind =
                flow.savedPickEmphasis(pickCount: picks.count, hasTypedPassword: hasTypedPassword) == .primary
                ? .filled : .quiet
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(picks) { pick in
                    Button {
                        signIn(with: pick)
                    } label: {
                        HStack(spacing: Metrics.Spacing.s) {
                            if flow.isBusy, flow.busyMatchID == pick.id {
                                Spinner(size: .small)
                            } else {
                                Text(pick.label)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                    .buttonStyle(.pill(pickFill, size: .row))
                    .disabled(flow.isBusy || life.isOutOfReach || paired == nil)
                    .accessibilityIdentifier(AID.signInMatch(requestForOwner.ref, pick.id))
                }
            }
        }
        if let matchesError {
            HStack(spacing: Metrics.Spacing.s) {
                Text(matchesError)
                    .font(.line).foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let onRefreshMatches {
                    Button(action: onRefreshMatches) {
                        if isLoadingMatches { Spinner(size: .small) } else { Text("Retry") }
                    }
                    .buttonStyle(.pill(.quiet, size: .compact))
                    .disabled(isLoadingMatches || flow.isBusy || life.isOutOfReach)
                }
            }
        }
        SignInField(prompt: "Email or username", text: accountText, content: .username)
        SignInField(prompt: "Password", text: $password, content: .password, isSecret: true)
            .focused($focus, equals: .login)
            .onSubmit(signIn)
        Toggle("Stay signed in on your computer", isOn: $staySignedIn)
            .font(.line)
            .foregroundStyle(Palette.fg)
            .tint(Palette.switchOn)
            .disabled(flow.isBusy || life.isOutOfReach || paired == nil)
        let manualFill: PillStyle.Kind =
            flow.manualSubmitEmphasis(pickCount: picks.count, hasTypedPassword: hasTypedPassword) == .primary
            ? .filled : .quiet
        Button(action: signIn) {
            if flow.isBusy, flow.busyMatchID == nil { Spinner(size: .small) } else { Text("Sign in") }
        }
        .buttonStyle(.pill(manualFill, size: .compact))
        .disabled(!canSignIn)
        .accessibilityIdentifier(AID.signInSubmit(requestForOwner.ref))
        if picks.isEmpty, !isLoadingMatches {
            Button("Bring it from your password app") {
                (password, focus) = ("", nil)
                door.open(.vault(.loginSources), zoom: .system)
            }
            .buttonStyle(.pill(.quiet, size: .compact))
            .disabled(flow.isBusy)
            .accessibilityIdentifier("signin.bringLogins")
        }
    }

    @ViewBuilder private var codeStep: some View {
        Text("Enter the code \(site) sent you").font(.bodyStrong).foregroundStyle(Palette.fg)
        if let otp = flow.onePasswordOtp {
            Button {
                verifyWithOnePassword(otp)
            } label: {
                if flow.isBusy { Spinner(size: .small) } else { Text("Use 1Password code") }
            }
            .buttonStyle(.pill(.quiet, size: .compact))
            .disabled(flow.isBusy || life.isOutOfReach || paired == nil)
        }
        SignInField(prompt: "Verification code", text: $code, content: .oneTimeCode)
            .focused($focus, equals: .code)
            .onSubmit(verify)
        HStack(spacing: Metrics.Spacing.s) {
            Button(action: verify) {
                if flow.isBusy { Spinner(size: .small) } else { Text("Verify") }
            }
            .buttonStyle(.pill(.filled, size: .compact))
            .disabled(!canVerify)
            .accessibilityIdentifier(AID.signInVerify(requestForOwner.ref))
            startOver.disabled(flow.isBusy)
        }
    }

    @ViewBuilder private var approvalStep: some View {
        if let approval = flow.approval {
            Text(
                approval.kind == .redirect
                    ? "Allow opening \(approval.targetHost)?"
                    : "Confirm you’re signed in?"
            )
            .font(.bodyStrong).foregroundStyle(Palette.fg)
            Text(
                approval.kind == .redirect
                    ? "Life won’t send your password to \(approval.targetHost). This allows one check there."
                    : "Life submitted the form on \(approval.targetHost), but couldn’t confirm your account."
            )
            .font(.line).foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: Metrics.Spacing.s) {
                Button {
                    approve(approval)
                } label: {
                    if flow.isBusy {
                        Spinner(size: .small)
                    } else {
                        Text(approval.kind == .redirect ? "Allow once" : "Use session")
                    }
                }
                .buttonStyle(.pill(.filled, size: .compact))
                .disabled(flow.isBusy || life.isOutOfReach || paired == nil)
                startOver.disabled(flow.isBusy)
            }
        } else {
            startOver
        }
    }

    @ViewBuilder private var captchaStep: some View {
        BrowserTurnStep(
            requestForOwner: requestForOwner, site: site, paired: paired, turn: $browserTurn, life: life,
            onEnded: { outcome, why in
                flow.finishBrowserTurn(outcome: outcome, why: why, challenge: browserTurn.challenge)
                if flow.step == .login { code = "" }
                focusAgain(after: .captcha)
            }
        )
        startOver
    }

    private var startOver: some View {
        Button("Start over") {
            life.dropPendingLogin()
            code = ""
            browserTurn.stop()
            flow.startOver()
        }
        .buttonStyle(.pill(.quiet, size: .compact))
    }

    private var caption: String {
        if flow.step == .captcha { return BrowserTurnStep.caption(site) }
        let base =
            need.interactive == true
            ? "Your password goes only to \(site), through your computer. Signing in lets Life act on \(site) for this task. Life keeps your password only if you tap Save, on this \(DestinationCopy.phone)."
            : "Your password goes only to \(site), through your computer. Life keeps it only if you tap Save, on this \(DestinationCopy.phone)."
        guard staySignedIn else { return base }
        return "\(base) Life will keep you signed in to \(site) on your computer until you sign out in Settings."
    }

    private var canSignIn: Bool { !flow.isBusy && !password.isEmpty && !life.isOutOfReach && paired != nil }
    private var trimmedCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canVerify: Bool { !flow.isBusy && !trimmedCode.isEmpty && !life.isOutOfReach && paired != nil }

    /// iOS fills the form it saw when a field took focus: focused while its fields are still coming in, AutoFill fills
    /// nothing. So a step's field takes focus once the step has faded in.
    private func focusOnceSettled() async {
        do { try await Task.sleep(for: Self.settlesAfter) } catch { return }
        guard !flow.isBusy, !flow.isDone else { return }
        focus = flow.step
    }

    private func signIn() {
        guard canSignIn, let paired, flow.startManualSignIn() else { return }
        let typed = accountText.wrappedValue.trimmingCharacters(in: .whitespacesAndNewlines)
        let form = SiteSignIn.Form(
            ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion,
            account: typed.isEmpty || typed == need.signInAccount ? nil : typed, password: password,
            staySignedIn: staySignedIn ? true : nil)
        password = ""
        run(from: .login) { [need] in try await life.signIn(form, need: need, isTyped: true, for: paired) }
    }

    private func signIn(with pick: SignInPick) {
        guard !life.isOutOfReach, let paired else { return }
        switch pick {
        case .onePassword(let match):
            guard flow.startMatch(pick.id) else { return }
            password = ""
            let request = SiteSignIn.OnePasswordSignIn(
                ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion,
                vaultId: match.vaultId, itemId: match.itemId, itemVersion: match.itemVersion,
                staySignedIn: staySignedIn ? true : nil)
            run(from: .login, refreshesMatches: true) { try await life.signInWithOnePassword(request, for: paired) }
        case .phone(let login):
            signIn(with: login, pickID: pick.id, for: paired)
        }
    }

    /// A login saved on this phone: Face ID reads its password, then the form's own path sends it. Cancelled, he
    /// stays on the form with saved choices still reachable and nothing is sent.
    private func signIn(with login: SavedLogin, pickID: String, for paired: PairedLife) {
        // The list was matched when the card opened: check again before Face ID reads a password for this site.
        guard SavedLogins.Origin(need.signInURL) == login.origin, flow.startMatch(pickID) else { return }
        password = ""
        Task {
            let read = await vault.savedLogins.password(for: login, reason: "Sign in to \(login.origin.text)")
            guard let read else {
                let exists: Bool = vault.savedLogins.list().contains { $0.ref == login.ref }
                flow.finishSavedPasswordMissing(stillExists: exists)
                return
            }
            send(login, password: read, for: paired)
        }
    }

    private func send(_ login: SavedLogin, password read: String, for paired: PairedLife) {
        let form = SiteSignIn.Form(
            ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion,
            account: login.account == need.signInAccount ? nil : login.account, password: read,
            staySignedIn: staySignedIn ? true : nil)
        run(from: .login) { [need] in try await life.signIn(form, need: need, isTyped: false, for: paired) }
    }

    private func verify() {
        guard canVerify, let paired, flow.startVerifyCode() else { return }
        let sent = SiteSignIn.Code(ref: requestForOwner.ref, code: trimmedCode)
        code = ""
        run(from: .code) { try await life.enterSignInCode(sent, for: paired) }
    }

    private func verifyWithOnePassword(_ otp: SiteSignIn.OnePasswordOtp) {
        guard !flow.isBusy, !life.isOutOfReach, let paired, flow.startVerifyCode() else { return }
        let request = SiteSignIn.OnePasswordCodeRequest(
            ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion,
            vaultId: otp.vaultId, itemId: otp.itemId, itemVersion: otp.itemVersion,
            challengeOrigin: otp.challengeOrigin)
        flow.clearOnePasswordOtp()
        run(from: .code) { try await life.enterOnePasswordCode(request, for: paired) }
    }

    private func approve(_ approval: SiteSignIn.Approval) {
        guard !life.isOutOfReach, let paired, flow.startApproval() else { return }
        let request = SiteSignIn.ApproveRequest(
            ref: requestForOwner.ref, cardVersion: requestForOwner.cardVersion,
            approvalKind: approval.kind, targetOrigin: approval.targetOrigin)
        run(from: .approval) { try await life.approveSignIn(request, for: paired) }
    }

    /// Refused on the same step, its field is still there and takes focus at once; a new step's waits for `body`'s task.
    private func focusAgain(after from: SiteSignIn.FlowStep) {
        if flow.step == from, !flow.isDone { focus = from }
    }

    /// One step, then what the site showed: signed in, a code to enter (again, with the site's words), or back to the
    /// login with its words. A refusal on the code step (the browser closed, the card changed) starts over too: the
    /// Mac holds no sign-in for that code any more.
    private func run(
        from: SiteSignIn.FlowStep, refreshesMatches: Bool = false,
        _ call: @escaping () async throws -> SiteSignIn.Answer
    ) {
        Task {
            do {
                let answer: SiteSignIn.Answer = try await call()
                flow.finish(answer: answer, from: from)
                if flow.step == .captcha { browserTurn = BrowserTurn.Flow() }
                if flow.step == .login { code = "" }
                focusAgain(after: from)
            } catch {
                let why: MCPError = MCPError.of(error)
                let isFailed: Bool = if case .failed = why { true } else { false }
                let shouldRefresh: Bool = flow.finish(
                    errorReason: why.reason, from: from, isFailed: isFailed, refreshesMatches: refreshesMatches)
                if flow.step == .login { code = "" }
                focusAgain(after: from)
                // A 1Password login refused (changed, moved, deleted, the token revoked): its list is read again once,
                // never auto-retrying the sign-in.
                if shouldRefresh { onRefreshMatches?() }
            }
        }
    }
}
