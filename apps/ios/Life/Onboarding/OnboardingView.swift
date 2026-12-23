import CaptureTypes
import LifeReadState
import LifeThreadState
import LifeWire
import Capture
import Foundation
import Incidents
import LifeUI
import PendantProtocol
import SwiftUI

/// The first pairing, in the thread under the greeting: "Set up your phone" (showing only unfinished items),
/// then the setup interview. Returning users see a single quiet "Set up your phone" row until tapped.
struct OnboardingView: View {
    /// One thing on screen this run: Life's words, his answer, or the setup list.
    private enum Turn {
        case life(String)
        case interview(String)
        case setup
    }

    /// When true (returning user with existing history or answered steps), collapse unfinished setup into one quiet row
    /// until tapped so the Welcome screen stays clean.
    let isCompactByDefault: Bool
    @Binding var isInterviewShown: Bool
    @State private var isExpanded = false
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(LifeThread.self) private var thread
    @Environment(\.scenePhase) private var scenePhase

    private var showsExpanded: Bool { !isCompactByDefault || isExpanded }

    @State private var turns: [Turn] = []
    /// The steps whose line was put this run.
    @State private var put: Set<OnboardingStep> = []
    /// Whether the opening lines were put: a step's line waits for them.
    @State private var isOpen = false
    /// Whether the user dismissed the setup card for this sitting.
    @State private var isSetupDismissed = false
    /// Per-row morphing pill state (`idle` -> `loading` -> `approved`) and rows completed during this sitting.
    /// Completed rows stay in place with green checkmarks for motivating progress until the next sitting or relaunch.
    @State private var pillStates: [PhoneAccess: ActionPillState] = [:]
    @State private var completedThisSitting: Set<PhoneAccess> = []
    @State private var inFlight: Set<PhoneAccess> = []
    /// Cross-fades the inline setup card to a centered "You're all set" celebration once every row is approved.
    @State private var showAllSet = false

    /// Rows visible in the setup card during this sitting: pending rows + anything completed in this sitting.
    private var displayedPendingAccesses: [PhoneAccess] {
        OnboardingStore.activeAccesses.filter {
            $0.isShownInCard(onboarding.status($0))
                || completedThisSitting.contains($0)
                || inFlight.contains($0)
                || ($0 == .pendant && capture.omiUpdate.isActiveAtSetup)
        }
    }

    /// Approved this sitting: its checkmark stays, but it is no longer left.
    private var doneThisSitting: Set<PhoneAccess> {
        completedThisSitting.union(pillStates.filter { $0.value == .approved }.keys)
    }

    /// What is truly left: the folded row's count and the open card's, one list.
    private var leftAccesses: [PhoneAccess] {
        PhoneAccess.left(OnboardingStore.activeAccesses, status: onboarding.status, done: doneThisSitting)
    }

    private func displayedStatus(_ access: PhoneAccess) -> PhoneAccess.Status {
        if completedThisSitting.contains(access) || pillStates[access] == .approved {
            return .allowed
        }
        return onboarding.status(access)
    }

    /// The setup list: the row whose Why? is open, and his pick under each (Life's, 0, until he picks).
    @State private var whyOpen: PhoneAccess?
    @State private var picks: [PhoneAccess: Int] = [:]

    /// The pendant's pairing: since it began, and whether it was given up.
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false
    @State private var showsLightGuide = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if isCompactByDefault {
                // Returning user: keep "Set up your phone" cleanly isolated from interview turns.
                if isExpanded && !isSetupDismissed && !displayedPendingAccesses.isEmpty {
                    setupCard.appears(Motion.arrives)
                } else if !leftAccesses.isEmpty {
                    compactRow
                }
            } else {
                ForEach(Array(turns.enumerated()), id: \.offset) { index, turn in
                    turnView(turn, isLatest: index == turns.count - 1).appears(Motion.arrives)
                }
                if let step = onboarding.next, put.contains(step) { controls(step).appears(Motion.arrives) }
                ForEach(onboarding.left, id: \.self) { step in leftRow(step) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await open() }
        .onChange(of: showsExpanded) { _, expanded in
            if !expanded { isInterviewShown = false }
            if expanded { putStep() }
        }
        .onDisappear {
            isInterviewShown = false
        }
        .onChange(of: onboarding.next, initial: true) { putStep() }
        // Back from iOS Settings: detect any newly granted permission and play its approval checkmark in place.
        .onChange(of: scenePhase) {
            if scenePhase == .active {
                returnedFromSettings()
            }
        }
        .onChange(of: pendantPairing) {
            if pendantPairing == .paired {
                pairingSince = nil
                if !completedThisSitting.contains(.pendant) {
                    pendantApproved()
                }
            } else if case .failed = pendantPairing {
                Motion.animate { pillStates[.pendant] = .idle }
            }
        }
        .onChange(of: PendantPairing.waitsForBluetooth(capture.shown.connection)) {
            if PendantPairing.waitsForBluetooth(capture.shown.connection) { hasGivenUp = false }
        }
        .givesUpPairing(
            since: capture.omiUpdate.holdsPairing || PendantPairing.waitsForBluetooth(capture.shown.connection)
                ? nil : pairingSince, phase: { pendantPairing },
            hasGivenUp: $hasGivenUp
        )
        .onDisappear { capture.leavePairing() }
    }

    /// Quiet single row for returning users with unfinished setup; same title as the expanded card.
    private var compactRow: some View {
        let count = leftAccesses.count
        return ThreadItemRow(
            title: Onboarding.setUpPhone, state: .later,
            face: .symbol("slider.horizontal.3"),
            line: count == 1 ? "1 thing left" : "\(count) things left",
            canFold: false,
            toggle: {
                Motion.animate {
                    isSetupDismissed = false
                    isExpanded = true
                }
            }
        ) { EmptyView() }
        .appears(Motion.arrives)
    }

    // MARK: Turns

    @ViewBuilder private func turnView(_ turn: Turn, isLatest: Bool) -> some View {
        switch turn {
        case .life(let words):
            lifeSays(words)
        case .interview(let words):
            if isLatest && onboarding.next == .setupInterview {
                lifeSays(words)
                    .onScrollVisibilityChange(threshold: 0.5) { isInterviewShown = $0 }
                    .onDisappear { isInterviewShown = false }
            } else {
                lifeSays(words)
            }
        case .setup:
            if !isSetupDismissed, !displayedPendingAccesses.isEmpty {
                setupCard
            } else if !isSetupDismissed, !isCompactByDefault {
                lifeSays(Onboarding.allOnPhone).appears(Motion.arrives)
            }
        }
    }

    private func lifeSays(_ words: String) -> some View {
        MarkdownView(text: words, isAnswer: true)
            .fixedSize(horizontal: false, vertical: true)
            .arrives(after: 0)
    }

    private func say(_ words: String) { turns.append(.life(words)) }

    /// A step he left: an ask, counted, that asks it again on its tap.
    private func leftRow(_ step: OnboardingStep) -> some View {
        ThreadItemRow(
            title: step.leftTitle, state: .later,
            face: .symbol("text.bubble"),
            line: Onboarding.leftLine, canFold: false,
            toggle: {
                Motion.animate {
                    put.remove(step)
                    onboarding.ask(again: step)
                }
            }
        ) { EmptyView() }
        .appears(Motion.arrives)
    }

    // MARK: Steps

    /// Reads what iOS and Life answer, then puts Life's line and the setup surface only while items remain unfinished.
    private func open() async {
        await onboarding.refresh()
        let pending = displayedPendingAccesses
        if turns.isEmpty, !pending.isEmpty {
            if !isCompactByDefault {
                let sources =
                    integrations.value?.all
                    .filter { ($0.group == .sources || $0.group == .messaging) && $0.isWorkingOrConnecting }
                    .map(\.name) ?? []
                say(Onboarding.introduction(reading: sources) + " " + Onboarding.leaveAny(pending.count))
            }
            turns.append(.setup)
        }
        isOpen = true
        putStep()
    }

    /// Puts the current step's line, once.
    private func putStep() {
        guard isOpen, let step = onboarding.next, !put.contains(step) else { return }
        let words = step.why + " **" + step.question + "**"
        turns.append(.interview(words))
        put.insert(step)
    }

    @ViewBuilder private func controls(_ step: OnboardingStep) -> some View {
        if step == .setupInterview {
            interview(step)
        }
    }

    /// The setup interview: one quiet Not now dismisses cleanly in place without posting fake chat bubbles.
    private func interview(_ step: OnboardingStep) -> some View {
        AnswerPills(
            answers: [.init(UICopy.later)], hasLater: false, isOneRow: true, identify: AID.onboarding,
            say: { _ in dismissStep(step) })
    }

    /// Cleanly dismisses a deferred onboarding step in place (no fake chat bubbles or leftover dead cards).
    private func dismissStep(_ step: OnboardingStep) {
        Motion.animate {
            switch step {
            case .setupInterview:
                turns.removeAll {
                    if case .interview = $0 { true } else { false }
                }
                isInterviewShown = false
            }
            onboarding.answer(step, isLeft: true)
        }
    }

    private func dismissSetupCard() {
        Motion.animate {
            if isCompactByDefault {
                isExpanded = false
            } else {
                isSetupDismissed = true
            }
        }
    }

    // MARK: Inline Set Up Your Phone Card (Locked Variant A: Airy Grouped List)

    private var setupCard: some View {
        let pending = displayedPendingAccesses
        let left = leftAccesses
        let remaining = left.count
        let firstRemaining = left.first
        return Group {
            // Never "You're all set" over a step that is still left (one went back to pending since).
            if showAllSet && left.isEmpty {
                AllSetInlineCard(onDismiss: dismissSetupCard)
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    setupCardHeader(count: remaining)
                    VStack(spacing: Metrics.Spacing.l) {
                        ForEach(pending, id: \.self) { access in
                            airyRow(access, isPrimary: access == firstRemaining)
                                .transition(
                                    .asymmetric(
                                        insertion: Motion.arrives,
                                        removal: .opacity.combined(with: .scale(scale: 0.96, anchor: .top))
                                    )
                                )
                        }
                    }
                }
                .transition(.opacity)
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.top, Metrics.Spacing.l)
        .padding(.bottom, Metrics.Spacing.l + Metrics.Spacing.xs)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .motion(Motion.standard, value: whyOpen)
        .motion(Motion.setupList, value: pending)
        .motion(Motion.standard, value: remaining)
        .motion(Motion.setupAllSet, value: showAllSet)
    }

    private func airyRow(_ access: PhoneAccess, isPrimary: Bool) -> some View {
        let status = displayedStatus(access)
        let isApproved = pillStates[access] == .approved
        let battery = capture.shown.batteryPercent.map { "battery \($0.value)%" }
        let isFlagged = !isApproved && (status == .off || PhoneAccess.needsSettings(status))
        let subtitle = isApproved ? approvedLine(for: access) : access.shortLine(status, paired: battery)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            Row(
                access: access,
                subtitle: subtitle,
                isFlagged: isFlagged,
                isApproved: isApproved,
                onToggle: {
                    guard !isApproved else { return }
                    Motion.animate { whyOpen = whyOpen == access ? nil : access }
                }
            ) {
                rowControl(access, status, isPrimary: isPrimary)
            }

            rowExtras(access, status: status, isApproved: isApproved, isOpen: whyOpen == access)
        }
        .accessibilityIdentifier(AID.onboarding("row-\(access.rawValue)"))
    }

    private func approvedLine(for access: PhoneAccess) -> String {
        switch access {
        case .pendant: PhoneCopy.paired
        case .location: "Always on"
        default: GlanceCopy.allowed
        }
    }

    private func setupCardHeader(count: Int) -> some View {
        HStack(alignment: .center) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                Text(Onboarding.setUpPhone).font(.rowTitle)
                Text(count == 0 ? "All set" : "\(count) left")
                    .font(.line)
                    .foregroundStyle(count == 0 ? Palette.ok : Palette.muted)
                    .contentTransition(.numericText())
                    .motion(Motion.standard, value: count == 0)
            }
            Spacer(minLength: 0)
            SetupDismissButton(label: "Dismiss setup for now", action: dismissSetupCard)
        }
    }

    @ViewBuilder private func rowExtras(
        _ access: PhoneAccess, status: PhoneAccess.Status, isApproved: Bool, isOpen: Bool
    ) -> some View {
        let indent = Metrics.Spacing.xl + Metrics.Spacing.m
        if access == .pendant {
            let selectedKind: DeviceKind? = PhoneAccess.pendantPick(pick(.pendant)).map {
                $0 == .omi ? .omi : .limitless
            }
            let display = PendantPairing.SetupDisplay(
                hasStarted: pairingSince != nil || hasGivenUp,
                isAllowed: status == .allowed,
                hasFailure: pairingFailure != nil,
                holdsPairing: capture.omiUpdate.holdsPairing,
                hasActiveUpdate: capture.omiUpdate.isActiveAtSetup)
            if display.showsPairingBox {
                PendantPairingBox(
                    name: "Your \(pendantName)", pairing: pendantPairing, battery: nil,
                    waitsForApproval: {
                        if case .pairingPending = capture.shown.connection { true } else { false }
                    }(),
                    checkingBluetooth: capture.shown.connection == .idle,
                    kind: selectedKind,
                    choose: choosePendant,
                    rescan: { Task { await startPairing() } },
                    notThisOne: capture.hasKnownPendant ? nil : { Task { await startPairing(skippingTried: true) } }
                )
                .padding(.leading, indent).padding(.top, Metrics.Spacing.s)
                .appears(Motion.arrives)
            }
            if display.showsUpdateSection {
                OmiUpdateSection(isPairing: true).padding(.leading, indent).padding(.top, Metrics.Spacing.s)
            }
            if let selectedKind, status != .allowed, pendantPairing != .paired {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    QuietChip(title: showsLightGuide ? "Hide light guide" : "Show light guide") {
                        Motion.animate(Motion.standard) { showsLightGuide.toggle() }
                    }
                    .accessibilityIdentifier("pendant.lightGuide.open")
                    if showsLightGuide { LightGuideRows(kind: selectedKind) }
                }
                .padding(.leading, indent).padding(.top, Metrics.Spacing.s)
            }
        }

        if isOpen && !isApproved {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                why(access, status)
                QuietChip(title: access == .pendant ? "I don’t have a pendant" : GlanceCopy.notNow) {
                    Motion.animate(Motion.setupList) {
                        if whyOpen == access { whyOpen = nil }
                        onboarding.skip(access)
                    }
                }
            }
            .padding(.leading, indent)
            .padding(.top, Metrics.Spacing.m)
            .padding(.bottom, Metrics.Spacing.xs)
            .appears(Motion.arrives)
        }
    }

    // MARK: Shared Row Controls & Details

    private func pillState(for access: PhoneAccess) -> ActionPillState {
        if let explicit = pillStates[access] { return explicit }
        return isBusy(access) ? .loading : .idle
    }

    /// Not asked: its Allow (Pair for the pendant). Limited/off/half: Settings. Keeps pill alive while loading or celebrating approval.
    @ViewBuilder private func rowControl(
        _ access: PhoneAccess, _ status: PhoneAccess.Status, isPrimary: Bool = true
    ) -> some View {
        let state = pillState(for: access)
        if access == .pendant && capture.omiUpdate.holdsPairing {
            if !capture.omiUpdate.state.isRunning {
                QuietChip(title: "Cancel pairing") {
                    capture.leavePairing()
                    pairingSince = nil
                    pillStates[.pendant] = .idle
                }
            }
        } else if access == .pendant && pairingFailure == .bluetoothOff {
            Text("Turn on Bluetooth in Settings › Bluetooth, then return to Life.").font(.line)
        } else if state == .approved || state == .loading || status == .notAsked {
            ActionPill(title: access.allow, isFilled: isPrimary, state: state) { allow(access) }
                .accessibilityIdentifier(AID.onboarding(access.rawValue))
        } else if PhoneAccess.needsSettings(status) || status == .half {
            ActionPill(title: GlanceCopy.settings, isFilled: false, state: state) { openAppSettings() }
                .accessibilityIdentifier(AID.onboarding("settings-\(access.rawValue)"))
        }
    }

    /// Why? under its row: the line, the example, the iPhone's two asks, the choice, how to change it, the note.
    @ViewBuilder private func why(_ access: PhoneAccess, _ status: PhoneAccess.Status) -> some View {
        Text(access.why).font(.body15).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        PermissionPreviewCard(access: access)
        if access == .location, PhoneAccess.isWaiting(status) {
            heading("The iPhone asks twice")
            NumberedSteps(steps: PhoneAccess.twice)
        }
        if let choices = access.choices, status == .notAsked || status == .skipped {
            heading(choices.heading)
            OptionCardGroup(options: choices.options, chosen: pick(access)) { choose(access, $0) }
        }
        if PhoneAccess.needsSettings(status) {
            heading("To change it")
            NumberedSteps(steps: access.fix(status))
        }
        if let note = access.note, status == .notAsked {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                Image(systemName: "lock").font(.meta)
                Text(note).font(.line)
            }
            .foregroundStyle(Palette.muted)
        }
    }

    private func heading(_ words: String) -> some View {
        Text(words).font(.heading).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.optical)
    }

    /// His pick under a row's Why?: the pendant's last is "I don't have one", kept, so its row reads skipped.
    private func pick(_ access: PhoneAccess) -> Int {
        access == .pendant && onboarding.record.hasNoPendant ? PhoneAccess.noPendantIndex : picks[access] ?? 0
    }

    private func choose(_ access: PhoneAccess, _ index: Int) {
        picks[access] = index
        if access == .pendant { onboarding.setNoPendant(index == PhoneAccess.noPendantIndex) }
    }

    private func isBusy(_ access: PhoneAccess) -> Bool {
        if let kind = PermissionsStore.kind(access) { return onboarding.permissions.asks[kind] == .saving }
        if case .failed = pendantPairing { return false }
        return pairingSince != nil
    }

    /// His Allow: smoothly enters loading state, prompts iOS, and ONLY after real approval morphs horizontally into a
    /// green checkmark that stays visible for the rest of this sitting so progress feels tangible.
    private func allow(_ access: PhoneAccess) {
        guard pillStates[access] == nil || pillStates[access] == .idle else { return }
        Motion.animate(Motion.pillLoading) {
            pillStates[access] = .loading
            if whyOpen == access { whyOpen = nil }
        }
        Task {
            // Keep the row pinned while iOS asks so a fast approval does not vanish before the checkmark animates.
            inFlight.insert(access)
            await onboarding.allow(access, pick: pick(access))
            if access == .pendant, onboarding.permissions.bluetooth != .off {
                inFlight.remove(access)
                await startPairing()
                if case .failed = pendantPairing {
                    Motion.animate(Motion.standard) { pillStates[access] = .idle }
                }
                return
            }
            let updated = onboarding.status(access)
            if updated == .allowed || updated == .asked {
                await celebrateApproval(access, preDelay: 0.28)
            } else {
                // Declined or partial (e.g. Location "While Using"): never show green checkmark; settle cleanly.
                guard await onboarding.flow.pause(.declinedReset) else { return }
                Motion.animate(Motion.standard) {
                    inFlight.remove(access)
                    pillStates[access] = .idle
                }
            }
        }
    }

    /// Re-reads iOS permissions when returning from Settings and plays the checkmark morph in place for newly granted rows.
    private func refreshOnReturnFromSettings() async {
        let before = Set(onboarding.pendingAccesses)
        await onboarding.permissions.refresh(noting: thread)
        let newlyApproved = before.filter {
            let s = onboarding.status($0)
            return (s == .allowed || s == .asked) && !completedThisSitting.contains($0) && !inFlight.contains($0)
        }
        guard !newlyApproved.isEmpty else { return }
        for access in newlyApproved {
            inFlight.insert(access)
            Task { await celebrateApproval(access, preDelay: 0.30) }
        }
    }

    /// Morphs the button horizontally into a green checkmark after a brief settle beat, keeps the completed row
    /// visible for this sitting, and cross-fades to "You're all set" once the final remaining row is approved.
    private func celebrateApproval(_ access: PhoneAccess, preDelay: Double) async {
        inFlight.insert(access)
        if preDelay > 0 {
            guard await onboarding.flow.pause(preDelay == 0.28 ? .allowPreDelay : .settingsPreDelay) else { return }
        }
        Motion.animate(Motion.pillApproved) {
            completedThisSitting.insert(access)
            inFlight.remove(access)
            pillStates[access] = .approved
            if whyOpen == access { whyOpen = nil }
        }
        if leftAccesses.isEmpty {
            guard await onboarding.flow.pause(.allSet) else { return }
            Motion.animate(Motion.setupAllSet) {
                showAllSet = true
            }
        }
    }

    // MARK: The pendant

    private var pendantName: String { PhoneAccess.pendant.choices?.options[pick(.pendant)].title ?? "pendant" }

    private var pairingFailure: PendantPairing.Failure? {
        .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision)
    }

    private var pendantPairing: PendantPairing {
        if capture.omiUpdate.holdsPairing { return .pairing }
        if let kind = PhoneAccess.pendantPick(pick(.pendant)).map({ $0 == .omi ? DeviceKind.omi : .limitless }),
            let help = pairingFailure?.setupHelp(for: kind)
        {
            return .failed(help)
        }
        return .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber)
    }

    private func startPairing(skippingTried: Bool = false) async {
        let kind: DeviceKind? = PhoneAccess.pendantPick(pick(.pendant)).map { $0 == .omi ? .omi : .limitless }
        let retry = !skippingTried && pairingFailure == .didNotPair ? capture.shown.connection.peripheral : nil
        hasGivenUp = false
        await capture.discoverPendant(kind: kind, skippingTried: skippingTried, retrying: retry) { pairingSince = .now }
    }

    /// His pick among several heard: the wait for it to pair starts now.
    private func choosePendant(_ pendant: DiscoveredPendant) {
        hasGivenUp = false
        pairingSince = .now
        Task { await capture.choosePendant(pendant.id) }
    }

    private func returnedFromSettings() { Task { await refreshOnReturnFromSettings() } }

    private func pendantApproved() { Task { await celebrateApproval(.pendant, preDelay: 0.25) } }

}
