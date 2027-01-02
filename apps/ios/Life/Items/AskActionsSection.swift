import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import MacLink
import SwiftUI

/// In-progress answer state lifted above `PageShell` so Duo portrait ↔ landscape rotation never drops multi-select
/// ticks or an open sign-in selection (SHARED-RULES §9).
struct AskInProgressState {
    var ticked: Set<String>?
    var isSigningIn = false
    var isApprovingRun = false
    var admin = AdminAttempt()
    var signInMatches: [SiteSignIn.Match] = []
    var signInMatchesError: String?
    var isLoadingMatches = false
    /// Logins saved on this phone for the card's exact origin (Vault 3b), listed from attributes alone.
    var savedLogins: [SavedLogin] = []
    var selectedMatch: SignInPick?
    /// An already-waiting code or CAPTCHA session on this card (for example from automatic sign-in).
    var signInWaiting: SiteSignIn.Answer?
    /// Explicit opt-in to keep the browser session on his computer until signed out in Settings (default off).
    var staySignedIn = false
}

/// An ask's answers inline under its card (Option A): why his last tap failed, the pills with their live progress
/// (`Sending…` / `Confirming…`, then `✓ Sent` / `✓ Done`), one-tap Later, and Undo. Every pill is an option's id;
/// the screen answers it.
struct AskActionsSection: View {
    let ask: RequestThreadItem
    /// The card as Life has it, else as it was when he answered.
    let requestForOwner: RequestForOwner?
    let action: ActionState<ActionProof>
    let tapped: String?
    /// While his change to the draft is redone, Send waits.
    let isRedoing: Bool
    let isEditingThisDraft: Bool
    /// A draft's answers are its `DraftAnswerBar`'s: here only Undo.
    var drawsAnswers = true
    /// Review file ids whose proof preview failed to load on this screen: disables affected approvals until retried or revised.
    var failedReviewFileIDs: Set<String> = []
    /// Active desktop handoff for a `show-on-computer` card (wire `computerHandoff` or live answer result).
    var activeHandoff: RequestForOwner.ComputerHandoff? = nil
    /// True while a `show-on-computer` tap is in flight waiting for the computer to acknowledge.
    var isRequestingHandoff = false
    /// Optional structured next-step guidance once shown (from `computerHandoff.nextStep`).
    var handoffDetailLine: String? = nil
    @Binding var isConfirmingUndo: Bool
    @Binding var inProgress: AskInProgressState
    let answer: (String) -> Void
    /// Done on a multi-select card: the options he ticked, sent together.
    let answerPicks: ([String]) -> Void
    /// One-tap Later with no `until`: Life returns at the card's persisted `askAgainAt` (SHARED-RULES §11).
    let later: () -> Void
    /// The next card, with no answer: Skip on a card about who someone is.
    let skip: () -> Void
    let cancelQueued: () -> Void
    let undo: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(VaultStore.self) private var vault
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var isStillWorking = false
    /// The card opened on a phone without the computer's password: the line that says so keeps its room once it is kept.
    @State private var beganWithoutPassword = false
    @State private var isContinuingRuntimeApproval = false
    @State private var isContinuedRuntimeApproval = false
    @State private var continueRuntimeApprovalError: String?

    /// Which answer is running or last ran comes from `runs.cardAnswer(on:)` first (so answers started from a
    /// notification, widget, Watch, or before leaving/reopening show the same sequence), falling back to `tapped`.
    private var activeTapped: String? {
        if let request = life.runs.cardAnswer(on: ask.ref, version: requestForOwner?.cardVersion)?.request {
            if request.options == [AnswerPills.later] { return AnswerPills.later }
            if requestForOwner?.isMultiSelect == true, request.options.count > 1 { return AppPillID.donePicks }
            if request.options.isEmpty, request.note != nil { return AppPillID.somethingElse }
            if let first = request.options.first { return first }
        }
        return tapped
    }
    private var isSend: Bool { requestForOwner?.options.first { $0.id == activeTapped }?.outgoing == true }
    /// His tap acts once outside Life (sends, adds an event): a failure that may have done it is never
    /// tried again from here. Any other answer is safe to tap again.
    private var isOnce: Bool {
        requestForOwner?.options.first { $0.id == activeTapped }.map { option in
            option.outgoing == true || option.adds == true
        }
            ?? false
    }
    private var isConfirmed: Bool { activeTapped != nil && action.isConfirmed(isSend: isSend) }
    private var failure: ActionFailure? { if case .failed(let failure, _) = action { failure } else { nil } }
    private var isUncertainOnce: Bool {
        guard !isConfirmed, isOnce, let failure else { return false }
        return failure.mayHaveHappened || (failure.isSameTap && failure.kind != "unreachable")
    }
    /// What he picked on a card answered before this screen opened: its pill stays, ticked, the others off.
    private var picked: String? {
        guard activeTapped == nil, !ask.isAnswerable else { return nil }
        let answers = requestForOwner.map { AskLook(requestForOwner: $0).answers } ?? []
        if requestForOwner?.isMultiSelect == true, ask.closed?.answer?.options.count ?? 0 > 0,
            ask.closed?.answer?.options.contains(where: { id in answers.contains { $0.id == id && $0.plainNo != true } }
            )
                == true
        {
            return AppPillID.donePicks
        }
        return ask.closed?.answer?.options.first { id in answers.contains { $0.id == id } }
    }

    var body: some View {
        Group {
            if cards.isQueued(ask.ref) {
                QueuedAnswerView(
                    chosenLabel: queuedLabel(on: requestForOwner),
                    isSending: cards.isSendingQueued(ask.ref, isAnswerRunning: action.isRunning),
                    cancelID: AID.askCancelQueued(ask.ref),
                    cancel: cancelQueued
                )
                .appears(Motion.fade)
            } else if drawsAnswers, let requestForOwner, ask.isAnswerable, !isEditingThisDraft,
                let activeHandoff, activeHandoff.state == .shown, !action.isRunning
            {
                ComputerHandoffStatusView(
                    state: .shown,
                    desktopSurface: requestForOwner.desktopSurface,
                    detailLine: handoffDetailLine
                )
                .appears(Motion.fade)
                let needsReverify =
                    requestForOwner.needs?.contains(where: { $0.kind == .access }) == true
                    || requestForOwner.options.contains { $0.role == .runCheck }
                if needsReverify {
                    pills(requestForOwner, allowRecommendation: false)
                }
            } else if drawsAnswers, let requestForOwner, ask.isAnswerable || isConfirmed || picked != nil,
                !isEditingThisDraft
            {
                if isUncertainOnce, let failure {
                    Text(failure.line(sends: isSend, checking: requestForOwner.draft?.channel))
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: PillStyle.Size.large.rawValue)
                        .accessibilityIdentifier(AID.askFailure(ask.ref))
                } else {
                    pills(requestForOwner)
                        .task(id: requestForOwner.ref) {
                            guard ask.isAnswerable,
                                let need = requestForOwner.needs?.first(where: { $0.kind == .signin })
                            else { return }
                            inProgress.savedLogins = vault.savedLogins.matching(need.signInURL)
                            await loadSignInMatches(for: requestForOwner, refresh: false)
                        }
                        // He brought it from his password app: it is offered on this card at once.
                        .onChange(of: vault.additions) {
                            guard ask.isAnswerable,
                                let need = requestForOwner.needs?.first(where: { $0.kind == .signin })
                            else { return }
                            inProgress.savedLogins = vault.savedLogins.matching(need.signInURL)
                        }
                }
            }

            if drawsAnswers, !isUncertainOnce {
                FailureRoom(
                    line: isConfirmed
                        ? nil : failure?.line(sends: isSend, checking: requestForOwner?.draft?.channel),
                    ref: ask.ref
                )
                .id(requestForOwner?.cardVersion)
            }

            if let signedIn = ask.autoSignInLine {
                Text(signedIn)
                    .font(.line)
                    .foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if drawsAnswers, ask.canContinueRuntimeApproval {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    if isContinuedRuntimeApproval {
                        HStack(spacing: Metrics.Spacing.s) {
                            Glyph(.tick, size: 16).foregroundStyle(Palette.ok)
                            Text("Continuing task").font(.rowTitle).foregroundStyle(Palette.ok)
                        }
                        .frame(maxWidth: .infinity, minHeight: PillStyle.Size.large.rawValue)
                        .background(Palette.tint, in: Capsule())
                    } else {
                        Button("Continue task") { continueRuntimeApproval() }
                            .buttonStyle(.pill(.filled, isBusy: isContinuingRuntimeApproval))
                            .disabled(isContinuingRuntimeApproval || life.isOutOfReach)
                            .accessibilityIdentifier(AID.askAnswer(ask.ref, "continue"))
                    }
                    if let continueRuntimeApprovalError {
                        Text(continueRuntimeApprovalError)
                            .font(.line)
                            .foregroundStyle(Palette.flag)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .appears(Motion.fade)
            }

            if isConfirmingUndo || (action.isRunning && ask.undoLine != nil) {
                SentLine(
                    phase: action.isRunning ? .undoing : .confirming(ask.undoLine ?? ""),
                    undo: undo,
                    keep: { isConfirmingUndo = false },
                    undoID: AID.askUndo(ask.ref)
                )
                .appears(Motion.fade)
            } else if ask.undoLine != nil || ask.state == .later, !action.isRunning {
                Button(GlanceCopy.undo, action: undo)
                    .buttonStyle(.pill(.quiet, size: .compact))
                    .accessibilityIdentifier(AID.askUndo(ask.ref))
            }
        }
        .task(id: life.runs.heardAt(.answer(ref: ask.ref))) { await watchStillWorking() }
        .onChange(of: calendarRecheck) { last, now in recheckCalendar(after: last, now: now) }
        .onAppear { beganWithoutPassword = offersUnlock && lacksPassword }
    }

    private func continueRuntimeApproval() {
        guard !isContinuingRuntimeApproval, !isContinuedRuntimeApproval else { return }
        (isContinuingRuntimeApproval, continueRuntimeApprovalError) = (true, nil)
        let ref = ask.ref
        Task {
            let reason = await life.continueRuntimeApproval(id: ref)
            isContinuingRuntimeApproval = false
            if let reason {
                continueRuntimeApprovalError = reason
            } else {
                isContinuedRuntimeApproval = true
            }
        }
    }

    private var calendarRecheck: CalendarRecheck {
        CalendarRecheck(isInFront: isTopLayer, calendar: settings?.value?.setting("appointmentsCalendar")?.value)
    }

    /// Back from choosing the calendar: Life's own read says whether the event can be added now, and he taps Add himself.
    private func recheckCalendar(after last: CalendarRecheck, now: CalendarRecheck) {
        guard now.isDue(after: last), ask.isAnswerable, let requestForOwner, requestForOwner.isMissingCalendar
        else { return }
        Task {
            await life.refreshItems()
            if cards.ask(requestForOwner.ref) == nil, let matter = requestForOwner.matter?.id {
                await life.refreshMatter(matter)
            }
        }
    }

    private var offersUnlock: Bool { requestForOwner?.options.contains { $0.unlocksHost == true } == true }

    /// Unlock has to be set up on this phone first: known here, before the computer answers anything.
    private var lacksPassword: Bool {
        PhoneServices.canUnlockComputer && !life.unlock.hasPassword && life.unlock.hasBiometry
    }

    private func watchStillWorking() async {
        isStillWorking = false
        guard let heard = life.runs.heardAt(.answer(ref: ask.ref)) else { return }
        let remaining = max(0, MacSilence.stillWorkingAfter - life.now().timeIntervalSince(heard))
        do { try await Task.sleep(for: .seconds(remaining)) } catch { return }
        if life.runs.heardAt(.answer(ref: ask.ref)) == heard { isStillWorking = true }
    }

    /// What he ticked on a multi-select card: his own ticks, else the recommended one; once answered, his answer.
    private func ticked(_ requestForOwner: RequestForOwner) -> Set<String> {
        if let answered = ask.closed?.answer?.options, !ask.isAnswerable { return Set(answered) }
        // The recommended one comes ticked only when it is a row he can untick (never the plain no or a hidden one).
        let rows = AskLook(requestForOwner: requestForOwner).answers.filter { $0.plainNo != true }.map(\.id)
        return inProgress.ticked ?? Set([requestForOwner.recommended].compactMap(\.self).filter(rows.contains))
    }

    /// A multi-select card's options, matching Level 1 `QuestionsBlock` checkboxes and surface.
    @ViewBuilder private func toggles(_ requestForOwner: RequestForOwner, look: AskLook) -> some View {
        let on = ticked(requestForOwner)
        let isLocked = !ask.isAnswerable || action.isRunning || isConfirmed
        let now = life.now()
        VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
            if ask.isAnswerable {
                Text(ChoiceCheckbox.pickHint).font(.meta).foregroundStyle(Palette.muted)
            }
            ForEach(look.answers.filter { $0.plainNo != true }, id: \.id) { option in
                toggleRow(
                    option,
                    label: look.label(option),
                    effect: requestForOwner.effect(for: option, now: now),
                    isRecommended: option.id == requestForOwner.recommended,
                    isOn: on.contains(option.id),
                    isLocked: isLocked
                ) {
                    inProgress.ticked = on.contains(option.id) ? on.subtracting([option.id]) : on.union([option.id])
                }
            }
        }
    }

    private func toggleRow(
        _ option: RequestForOwner.Option,
        label: String,
        effect: String?,
        isRecommended: Bool,
        isOn: Bool,
        isLocked: Bool,
        toggle: @escaping () -> Void
    ) -> some View {
        let layout =
            dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
            : AnyLayout(HStackLayout(alignment: .top, spacing: Metrics.Spacing.m))
        return Button(action: toggle) {
            layout {
                ChoiceCheckbox(isOn: isOn)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(label).font(.rowTitle).foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                        if isRecommended {
                            Spacer(minLength: Metrics.Spacing.zero)
                            Text("Suggested").font(.heading).foregroundStyle(Palette.ai)
                        }
                    }
                    if let effect, !effect.isEmpty {
                        Text(effect).font(.body15).foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card(isOn ? Palette.glass : Palette.wash)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: Metrics.Question.pressed))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(isOn ? .isSelected : [])
        .accessibilityValue(isOn ? "Selected" : "Not selected")
        .accessibilityHint("Checkbox")
        .accessibilityIdentifier(AID.askAnswer(ask.ref, option.id))
        .disabled(isLocked)
    }

    /// An option's words on its pill: plain answers always return their own label so the tapped option never turns into
    /// a duplicate "Try again"; only once-only answers switch to "May have gone" / "Not sent".
    private func label(_ option: RequestForOwner.Option, look: AskLook) -> String {
        guard !isConfirmed, let failure, option.id == tapped, isOnce else { return look.label(option) }
        return failure.mayHaveHappened ? GlanceCopy.mayHaveGone : GlanceCopy.notSent
    }

    @ViewBuilder private func pills(_ requestForOwner: RequestForOwner, allowRecommendation: Bool = true) -> some View {
        let look = AskLook(requestForOwner: requestForOwner)
        if requestForOwner.isMultiSelect { toggles(requestForOwner, look: look) }
        // His sign-in form open: its own Sign in stands in for the card's.
        let options = (requestForOwner.isMultiSelect ? look.answers.filter { $0.plainNo == true } : look.answers)
            .filter { !(inProgress.isSigningIn && ask.isAnswerable && $0.signsIn == true) }
            // The admin form's own Run once stands in for the card's; only the iPhone can run it.
            .filter {
                !($0.runsAdmin == true && ask.isAnswerable
                    && (inProgress.isApprovingRun || !PhoneServices.canUnlockComputer))
                    && !($0.unlocksHost == true && ask.isAnswerable && !PhoneServices.canUnlockComputer)
            }
        // An event with no calendar yet: its Add's place chooses one.
        let choosesCalendar = { (option: RequestForOwner.Option) in
            ask.isAnswerable && !action.isRunning && !isConfirmed && requestForOwner.needsCalendar(option)
        }
        let pillID = { (option: RequestForOwner.Option) in
            choosesCalendar(option) ? AppPillID.chooseCalendar : option.id
        }
        let tickedIDs = ticked(requestForOwner)
        let tickedInOrder = requestForOwner.options.map(\.id).filter(tickedIDs.contains)
        let donePicksProofReason =
            requestForOwner.isMultiSelect
            ? requestForOwner.unavailableProofReason(
                forOptions: tickedInOrder, failedFileIDs: failedReviewFileIDs)
            : nil
        let multi =
            requestForOwner.isMultiSelect
            ? [
                AnswerPills.Answer(
                    id: AppPillID.donePicks,
                    label: ChoiceCheckbox.confirmLabel(count: tickedIDs.count),
                    accessibilityDisabledReason: donePicksProofReason)
            ] : []
        let signInNetwork = ask.isAnswerable && door != nil ? requestForOwner.phoneSignInNetwork : nil
        let signInHere: [AnswerPills.Answer] =
            signInNetwork == nil
            ? [] : [.init(id: AppPillID.signInHere, label: PhoneCopy.signInHere(DestinationCopy.phone))]
        let signInPicks: [SignInPick] = SignInPick.all(inProgress.signInMatches, inProgress.savedLogins)
        let signInNeed = requestForOwner.needs?.first { $0.kind == .signin }
        let showsOuterSignInPicks: Bool =
            !inProgress.isSigningIn && ask.isAnswerable && signInNeed != nil
        if showsOuterSignInPicks, signInNeed?.interactive == true {
            Text("Signing in lets Life act on \(signInNeed?.signInSite ?? "the site") for this task.")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        if showsOuterSignInPicks, !signInPicks.isEmpty {
            let pickFill: PillStyle.Kind =
                SiteSignIn.Flow().savedPickEmphasis(pickCount: signInPicks.count) == .primary ? .filled : .quiet
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                ForEach(signInPicks) { pick in
                    Button {
                        inProgress.selectedMatch = pick
                        inProgress.isSigningIn = true
                    } label: {
                        Text(pick.label).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.pill(pickFill, size: .row))
                    .disabled(life.isOutOfReach)
                    .accessibilityIdentifier(AID.signInMatch(requestForOwner.ref, pick.id))
                }
                Toggle("Stay signed in on your computer", isOn: $inProgress.staySignedIn)
                    .font(.line)
                    .foregroundStyle(Palette.fg)
                    .tint(Palette.switchOn)
                    .disabled(life.isOutOfReach)
            }
            .appears(Motion.fade)
        }
        if showsOuterSignInPicks, let signInMatchesError = inProgress.signInMatchesError {
            HStack(spacing: Metrics.Spacing.s) {
                Text(signInMatchesError)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier(AID.signInSaid(requestForOwner.ref))
                Button {
                    Task { await loadSignInMatches(for: requestForOwner, refresh: true) }
                } label: {
                    if inProgress.isLoadingMatches { Spinner(size: .small) } else { Text("Retry") }
                }
                .buttonStyle(.pill(.quiet, size: .compact))
                .disabled(inProgress.isLoadingMatches || life.isOutOfReach)
            }
        }
        let captchaSite: String? = ask.isAnswerable ? requestForOwner.captchaSite : nil
        if let captchaSite { PageBrowserTurn(requestForOwner: requestForOwner, site: captchaSite, life: life) }
        let browserPageSite: String? = ask.isAnswerable ? requestForOwner.browserPageSite : nil
        if let browserPageSite {
            OpenCheckout(
                requestForOwner: requestForOwner, site: browserPageSite, isOutOfReach: life.isOutOfReach)
        }
        let hasGuess = look.guess != nil
        let recommendsSignIn: Bool = requestForOwner.options.contains { option in
            option.id == requestForOwner.recommended && option.signsIn == true
        }
        let suppressesSignInPick: Bool =
            showsOuterSignInPicks && recommendsSignIn
            && SiteSignIn.Flow.suppressesCardRecommendation(pickCount: signInPicks.count)
        let isPluginCard = requestForOwner.plugin != nil
        let pick: String? =
            !allowRecommendation || suppressesSignInPick
            ? nil
            : requestForOwner.isMultiSelect
                ? AppPillID.donePicks
                // Cream only when the server sends an explicit recommendation (SHARED-RULES §3).
                : requestForOwner.filledPick.map { id in options.first { $0.id == id }.map(pillID) ?? id }
        let blocked =
            !isConfirmed && isOnce && (failure?.canTryAgain == false || failure?.stopped?.remainder != nil)
            ? activeTapped : nil
        let isOutOfReach = life.isOutOfReach
        // Never a second send, event or run Life refuses (`mayHaveHappened` or `retry == .no`), and never an outward
        // action while his computer is out of reach (SHARED-RULES §5).
        let disabled = Set(
            options.filter { option in
                (option.id == blocked && !choosesCalendar(option))
                    || (isRedoing && option.outgoing == true)
                    || (isOutOfReach && SendTap.isOutwardAction(option, on: requestForOwner))
                    || requestForOwner.unavailableProofReason(
                        forOption: option.id, failedFileIDs: failedReviewFileIDs) != nil
            }.map(pillID)
                + (requestForOwner.isMultiSelect && (tickedIDs.isEmpty || donePicksProofReason != nil)
                    ? [AppPillID.donePicks] : []))

        // His tap's pill, when it is one of these (a person picked on the card has none).
        let tappedPill = activeTapped.flatMap { id in
            id == AnswerPills.later || id == AppPillID.donePicks || id == AppPillID.somethingElse
                || options.contains { $0.id == id } ? id : nil
        }
        let isComputerStep: Bool =
            requestForOwner.options.first { $0.id == activeTapped }?.role == .showOnComputer
        let busyStatus: String? =
            action.isRunning
            ? (isComputerStep ? "On your computer" : (isStillWorking ? "Still working" : nil))
            : nil
        // A send's arrow, unless its pill now says what became of his tap.
        let sends = requestForOwner.options.first { $0.outgoing == true }.flatMap {
            $0.id == activeTapped && failure != nil && !isConfirmed ? nil : $0.id
        }

        let hasSkipOption: Bool = options.contains { option in
            option.id == AppPillID.skip || option.label.caseInsensitiveCompare(UICopy.skip) == .orderedSame
        }

        let hasSomethingElse = !isPluginCard && ask.isAnswerable && requestForOwner.takesSomethingElse
        let activeComposerOption: String? = {
            guard let edit = cards.activeCardAnswer(ask.ref), case .answeringCard(let option, _) = edit.kind
            else { return nil }
            return option ?? AppPillID.somethingElse
        }()
        let now = life.now()
        let needsUnlockSetUp: Bool = offersUnlock && lacksPassword
        let laterEffect = isConfirmed ? nil : requestForOwner.laterEffect(now: now)
        AnswerPills(
            answers: signInHere + (hasGuess ? [.init(id: AppPillID.guess, label: GlanceCopy.yes)] : []) + multi
                + options.map { option in
                    let outOfReachWhy =
                        isOutOfReach ? SendTap.outOfReachReason(for: option, on: requestForOwner) : nil
                    let proofWhy = requestForOwner.unavailableProofReason(
                        forOption: option.id, failedFileIDs: failedReviewFileIDs)
                    let isSetUpFirst: Bool =
                        option.unlocksHost == true && (needsUnlockSetUp || beganWithoutPassword)
                    return AnswerPills.Answer(
                        id: pillID(option),
                        label: choosesCalendar(option) ? PhoneCopy.chooseCalendar : label(option, look: look),
                        icon: option.role == .showOnComputer || option.showsComputer == true ? .computer : nil,
                        effect: isSetUpFirst
                            ? PhoneCopy.setUpUnlock : requestForOwner.effect(for: option, now: now),
                        isEffectSpent: isSetUpFirst && !needsUnlockSetUp,
                        disabledReason: proofWhy == nil ? outOfReachWhy : nil,
                        accessibilityDisabledReason: proofWhy
                    )
                }
                + (requestForOwner.isAboutWho && !hasSkipOption ? [.init(id: AppPillID.skip, label: UICopy.skip)] : [])
                + (hasSomethingElse ? [.init(id: AppPillID.somethingElse, label: "Something else")] : []),
            recommended: signInNetwork != nil && allowRecommendation
                ? AppPillID.signInHere : hasGuess ? AppPillID.guess : pick,
            active: activeComposerOption,
            sends: sends,
            // Hide Later when the server has not supplied a return time (`askAgainAt`; SHARED-RULES §11).
            hasLater: !isPluginCard && requestForOwner.takesLater
                && requestForOwner.laterEffect(now: now) != nil,
            laterEffect: laterEffect,
            isOneRow: !isPluginCard && look.isYesNo,
            busy: action.isRunning ? tappedPill : nil,
            busyStatus: busyStatus,
            confirmed: (isConfirmed ? tappedPill : picked).map { id in
                if id == AnswerPills.later { return (id: id, label: UICopy.later) }
                if id == AppPillID.donePicks || id == AppPillID.somethingElse {
                    return (id: id, label: GlanceCopy.done)
                }
                if let outcome = requestForOwner.plugin?.outcome(of: id) { return (id: id, label: outcome) }
                let option = requestForOwner.options.first { $0.id == id }
                // A send Life never saw go keeps its own words, never "Sent".
                // A command he approved is not "Done" until the computer says so: the card's header says how it goes.
                let isUnsent =
                    option?.runsAdmin == true || (id == picked && option?.outgoing == true && ask.closed?.sent == nil)
                return (
                    id: id,
                    label: isUnsent ? option.map(look.label) ?? GlanceCopy.done : option?.doneLabel ?? GlanceCopy.done
                )
            },
            isUnproven: AnswerOutcome.isRunNotDone(closed: ask.closed),
            disabled: disabled,
            identify: { id in
                id == AppPillID.donePicks || id == AppPillID.signInHere || id == AppPillID.somethingElse
                    || id == AppPillID.chooseCalendar || options.contains { $0.id == id }
                    ? AID.askAnswer(ask.ref, id) : nil
            },
            say: { id in
                if id == AnswerPills.later { return later() }
                if id == AppPillID.skip { return skip() }
                let note = requestForOwner.options.first { $0.id == id && $0.takes == .note }
                if id == AppPillID.somethingElse || note != nil {
                    cards.beginDraftEdit(
                        DraftEdit(
                            ref: requestForOwner.ref, title: look.title(fallback: ask.title),
                            matter: requestForOwner.matter?.id,
                            kind: .answeringCard(
                                option: note?.id, label: note.map { look.label($0) } ?? "Something else"),
                            cardVersion: requestForOwner.cardVersion))
                    return
                }
                if id == AppPillID.signInHere, let signInNetwork {
                    door?.open(.settings(.root(.reconnectNetwork(signInNetwork))), zoom: .system)
                    return
                }
                if id == AppPillID.chooseCalendar {
                    cards.choosesCalendar(requestForOwner.ref, cardVersion: requestForOwner.cardVersion)
                    door?.openPage(SettingsPlace("appointmentsCalendar"), in: settings?.value, zoom: .system)
                    return
                }
                if id == AppPillID.donePicks {
                    guard donePicksProofReason == nil else { return }
                    return answerPicks(tickedInOrder)
                }
                if requestForOwner.asker == "life", id == "open_encryption" {
                    door?.open(.computer(.encryption), zoom: .system)
                    return
                }
                // See my computer opens its screen and answers nothing: the card is still here when he is back.
                if requestForOwner.options.contains(where: { $0.id == id && $0.showsComputer == true }) {
                    door?.open(
                        .computer(.screen(ComputerScreenPresentation(card: requestForOwner, option: id))), zoom: .system
                    )
                    return
                }
                // A sign-in card's Sign in opens its form: only the site, signed in, answers it.
                if requestForOwner.options.contains(where: { $0.id == id && $0.signsIn == true }) {
                    inProgress.selectedMatch = nil
                    return inProgress.isSigningIn.toggle()
                }
                // Run once opens its form: only the computer's password, accepted by macOS, answers it.
                if requestForOwner.options.contains(where: { $0.id == id && $0.runsAdmin == true }) {
                    inProgress.isApprovingRun = true
                    // With one kept, this tap is enough: Face ID asks at once.
                    if life.isMacPasswordKept, let command = requestForOwner.needs?.compactMap(\.adminCommand).first {
                        inProgress.admin.run(
                            life, requestForOwner, typed: nil, computer: command.computer, for: life.pairedLife)
                    }
                    return
                }
                answer(id)
            }
        )
        if let captchaSite {
            Text(BrowserTurnStep.caption(captchaSite)).font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        if !PhoneServices.canUnlockComputer, ask.isAnswerable,
            requestForOwner.options.contains(where: { $0.runsAdmin == true })
        {
            Text(PhoneCopy.runFromPhone).font(.line).foregroundStyle(Palette.muted)
        }
        if !PhoneServices.canUnlockComputer, ask.isAnswerable, offersUnlock {
            Text(PhoneCopy.unlockFromPhone).font(.line).foregroundStyle(Palette.muted)
        }
        if inProgress.isApprovingRun, ask.isAnswerable,
            let command = requestForOwner.needs?.compactMap(\.adminCommand).first
        {
            AdminForm(requestForOwner: requestForOwner, command: command, attempt: inProgress.admin)
                .appears(Motion.fade)
        }
        if inProgress.isSigningIn, ask.isAnswerable,
            let need = requestForOwner.needs?.first(where: { $0.kind == .signin })
        {
            SignInForm(
                requestForOwner: requestForOwner, need: need, matches: inProgress.signInMatches,
                saved: inProgress.savedLogins,
                matchesError: inProgress.signInMatchesError, isLoadingMatches: inProgress.isLoadingMatches,
                initialMatch: inProgress.selectedMatch,
                waiting: inProgress.signInWaiting,
                staySignedIn: $inProgress.staySignedIn,
                onRefreshMatches: {
                    Task { await loadSignInMatches(for: requestForOwner, refresh: true) }
                }
            )
            .appears(Motion.fade)
        }
    }

    private func loadSignInMatches(for requestForOwner: RequestForOwner, refresh: Bool) async {
        guard !life.isOutOfReach, let paired = life.pairedLife else { return }
        inProgress.isLoadingMatches = true
        defer { inProgress.isLoadingMatches = false }
        do {
            let answer = try await life.signInMatches(
                SiteSignIn.MatchesRequest(ref: requestForOwner.ref, refresh: refresh ? true : nil), for: paired)
            inProgress.signInMatches = answer.matches
            inProgress.signInMatchesError = answer.error
            inProgress.signInWaiting = answer.waiting
            if answer.waiting != nil {
                inProgress.isSigningIn = true
            }
        } catch {
            let failure = MCPError.of(error)
            if failure != .cancelled {
                inProgress.signInMatchesError = failure.reason
            }
        }
    }

    /// Plain words for the answer waiting in the offline queue for this card, if known.
    private func queuedLabel(on requestForOwner: RequestForOwner?) -> String? {
        guard let entry = cards.queued.entry(for: ask.ref) else { return nil }
        if entry.request.options == [AnswerPills.later] { return UICopy.later }
        if let name = entry.request.name, !name.isEmpty { return name }
        guard let first = entry.request.options.first else { return nil }
        return requestForOwner?.options.first { $0.id == first }?.label
    }
}

/// Why his last tap failed, under the answers. Each line that stood keeps its room as he tries again, so nothing moves.
struct FailureRoom: View {
    let line: String?
    let ref: String
    @State private var stood: [String] = []

    private var lines: [String] {
        guard let line, !stood.contains(line) else { return stood }
        return stood + [line]
    }

    var body: some View {
        if !lines.isEmpty {
            ZStack(alignment: .topLeading) {
                ForEach(lines, id: \.self) { said in
                    Text(said)
                        .font(.line)
                        .foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.askFailure(ref))
                        .heldOutOfSight(said != line)
                }
            }
            .onChange(of: line, initial: true) { stood = lines }
        }
    }
}
