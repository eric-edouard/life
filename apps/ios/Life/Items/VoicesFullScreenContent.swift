import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The voices page (Group 5, SHARED-RULES §9 & §10):
/// - Opens on `VoicesList`: inline Play per row, "One by one" walks every waiting voice and returns to the list.
/// - One voice at a time owns its `PageShell` directly so iPhone Duo open landscape splits cleanly (moment left,
///   answers right) with counter + `Skip` top right.
/// - Nothing auto-plays audio: Play starts strictly on tap. Transcripts show at full brightness so he can answer
///   silently, and every answer is live at once (during playback or with no audio).
/// - "A stranger", "TV or video" and "Don’t ask again" stay separate; "TV or video" states that it removes this speech
///   from his conversations; no cream on "Who is this?" (the Ask Life field is there to say who it is).
struct VoicesFullScreenContent: View {
    private static let pillMinimumScale: CGFloat = 0.7

    /// What he chose to see: the list, one voice he tapped, or every voice one by one.
    enum Showing: Equatable {
        case list
        case one(String)
        case walk(CardWalk)
    }

    let presentationID: UUID
    /// A voice to open on (a link to one voice); nil: the list.
    var initialRef: String?
    @State private var chosen: Showing?
    @State private var clip = 0
    /// The answer he tapped last: its pill spins while Life takes it.
    @State private var tapped: String?
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(Toasts.self) private var toasts: Toasts?
    @Environment(\.calendar) private var calendar
    @Environment(\.dynamicTypeSize) private var size

    private var asks: [RequestThreadItem] { life.cards.voiceAsks }
    private var openRefs: [String] { asks.map(\.ref) }
    private var showing: Showing { chosen ?? initialRef.map(Showing.one) ?? .list }

    /// The voice to draw now: the one he chose while it waits (or is queued offline so he can inspect/Cancel), or a
    /// walk's next waiting one once he answered it.
    private var current: RequestForOwner? {
        let isOpen = { (ref: String) in openRefs.contains(ref) }
        switch showing {
        case .list:
            return nil
        case .one(let ref):
            if let open = asks.first(where: { $0.ref == ref })?.requestForOwner { return open }
            if life.cards.isQueued(ref) { return life.cards.ask(ref)?.requestForOwner }
            return nil
        case .walk(let walk):
            let ref = isOpen(walk.ref) ? walk.ref : walk.next(isOpen: isOpen)?.ref
            return ref.flatMap { id in asks.first { $0.ref == id }?.requestForOwner }
        }
    }

    private var walkCounter: String? {
        if case .walk(let walk) = showing { return walk.counter }
        return nil
    }

    private var action: ActionState<ActionProof> { current.map { life.state(of: .answer(ref: $0.ref)) } ?? .idle }
    private var isRunning: Bool { action.isRunning }
    /// His answer here went through and the voice is about to leave. An answer from before (an undo, Later, a reopened
    /// voice) or one that leaves the card open never holds the voice's taps.
    private var isAnswered: Bool { action.isConfirmed(isSend: false) }

    var body: some View {
        Group {
            if let ownerRequest = current {
                PageShell(
                    trailingLabel: walkCounter,
                    hasTrailing: !life.cards.isQueued(ownerRequest.ref),
                    trailing: { skipButton(ownerRequest.ref) },
                    content: {
                        voiceContextPane(ownerRequest)
                            .id(ownerRequest.ref)
                            .appears(Motion.nextStep)
                    },
                    actions: {
                        voiceActionsPane(ownerRequest)
                            .id(ownerRequest.ref)
                            .appears(Motion.nextStep)
                    }
                )
            } else {
                PageShell {
                    VoicesList(
                        named: life.cards.namedVoices.filter { !openRefs.contains($0.ref) },
                        heard: heard,
                        open: { ref in show(.one(ref)) },
                        oneByOne: { CardWalk(openRefs, isOpen: { _ in true }).map { show(.walk($0)) } }
                    )
                    .appears(Motion.replaces)
                }
            }
        }
        .motion(Motion.standard, value: current?.ref)
        // The waiting voices changed: a walk keeps what came since at its end and its place; a voice he tapped and
        // answered gives way to the list unless he is inspecting its queued state.
        .onChange(of: openRefs) { _, refs in
            switch showing {
            case .list: break
            case .one(let ref):
                if !refs.contains(ref), !life.cards.isQueued(ref) { chosen = .list }
            case .walk(let walk):
                let more = walk.adding(refs)
                chosen =
                    refs.contains(more.ref) ? .walk(more) : more.next(isOpen: refs.contains).map(Showing.walk) ?? .list
            }
        }
        .onAppear {
            if let ref = current?.ref { forgetEarlierAnswer(ref) }
            life.cards.registerOpenedAsk(id: presentationID)
            life.cards.changeOpenedAsk(id: presentationID, current.map { .open($0.ref) } ?? .clear)
            life.voiceNameTypedHandler = (
                id: presentationID,
                handle: { target in await submitTypedVoiceName(for: target) }
            )
        }
        .onChange(of: current?.ref) { previous, ref in
            if let previous, life.cards.naming == previous { life.cards.naming = nil }
            (clip, tapped) = (0, nil)
            if let ref { forgetEarlierAnswer(ref) }
            life.cards.changeOpenedAsk(id: presentationID, ref.map { .open($0) } ?? .clear)
        }
        .onDisappear {
            let isStillMounted = door?.allFieldPages.contains { $0.what.askID == presentationID } ?? false
            guard !isStillMounted else { return }
            if life.voiceNameTypedHandler?.id == presentationID { life.voiceNameTypedHandler = nil }
            life.cards.closeOpenedAsk(id: presentationID)
        }
    }

    private func skipButton(_ ref: String) -> some View {
        Button(UICopy.skip) { skip(ref) }
            .font(.lineStrong)
            .foregroundStyle(Palette.fg)
            .identified(AID.voicesAnswer(AppPillID.skip))
    }

    /// A voice back after an answer that went through (an undo, Later, Life asking again) arrives fresh: its old done
    /// would hold every tap, since a done answer holds the voice's taps until it leaves.
    private func forgetEarlierAnswer(_ ref: String) {
        if case .succeeded = life.state(of: .answer(ref: ref)) { life.forget(.answer(ref: ref)) }
    }

    private func show(_ next: Showing) {
        (clip, tapped) = (0, nil)
        chosen = next
    }

    /// Past the voice he is on without answering it: the next one of a walk, else the list. It stays until he says.
    private func skip(_ ref: String) {
        guard case .walk(let walk) = showing,
            let next = walk.next(isOpen: { $0 != ref && openRefs.contains($0) })
        else {
            show(.list)
            return
        }
        show(.walk(next))
    }

    // MARK: One voice — Duo split panes (moment left; answers right)

    private func voiceContextPane(_ ownerRequest: RequestForOwner) -> some View {
        let isNaming = life.cards.naming == ownerRequest.ref
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(ownerRequest.question.isEmpty ? "Who is this?" : ownerRequest.question)
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                Text(heardLine(ownerRequest))
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }

            if !ownerRequest.clips.isEmpty { moment(ownerRequest) }

            if !isNaming, let why = ownerRequest.voiceGuessReason {
                Text(why)
                    .font(.line)
                    .foregroundStyle(Palette.ai)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .allowsHitTesting(!isRunning && !isAnswered)
    }

    private func voiceActionsPane(_ ownerRequest: RequestForOwner) -> some View {
        let isNaming = life.cards.naming == ownerRequest.ref
        let isQueued = life.cards.isQueued(ownerRequest.ref)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if !isNaming, !isQueued, ownerRequest.voiceGuessedOption == nil, ownerRequest.namingOption != nil {
                // No guess: him first, then who was there — kept with the other answers so Duo split puts all
                // tappable identity choices in the right pane alongside the rest of the answers.
                let likely = ownerRequest.likelyPeople.filter { !$0.isOwner }.prefix(5)
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("Who was there")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                    PersonChips(people: [.owner] + likely) { party in
                        pickVoiceCandidate(party, on: ownerRequest)
                    }
                }
            }

            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if !isNaming, let reach = ownerRequest.voiceReachLine {
                    Text(reach)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity)
                }

                if isQueued {
                    QueuedAnswerView(
                        chosenLabel: queuedLabel(ownerRequest),
                        isSending: life.cards.isSavingQueued(ownerRequest.ref) || isRunning,
                        cancelID: AID.askCancelQueued(ownerRequest.ref)
                    ) {
                        tapped = nil
                        Motion.animate { life.cancelQueued(ownerRequest.ref) }
                    }
                    .appears(Motion.fade)
                } else if isNaming {
                    naming(ownerRequest)
                } else {
                    answers(ownerRequest)
                }
            }

            // His last tap that did not go through, until he taps again.
            if case .failed(let failure, _) = action {
                Text(failure.line(sends: false))
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.askFailure(ownerRequest.ref))
            }
        }
        // Nothing takes a tap while an answer goes, nor in the moment its done shows before the next voice.
        .allowsHitTesting(!isRunning && !isAnswered)
        .motion(Motion.standard, value: life.cards.naming)
        // A name picked or typed (the list, or Ask Life's Send) leaves the people: the pill that opened them spins.
        .onChange(of: life.cards.naming) { previous, current in
            if previous == ownerRequest.ref, current == nil {
                tapped = ownerRequest.namingOption?.id
            }
        }
        .onDisappear {
            if life.cards.naming == ownerRequest.ref { life.cards.naming = nil }
        }
    }

    /// When it was heard last and in which conversation: "Dinner at Paul’s · Wed at 16:24".
    private func heardLine(_ ownerRequest: RequestForOwner) -> String {
        let latest = ownerRequest.latestVoiceClip
        let when = latest.flatMap(heard).map { "Heard " + $0 } ?? "Heard"
        return [latest?.conversation, when].compactMap(\.self).joined(separator: " · ")
    }

    /// "today at 16:24" or "Wed at 16:24", in the zone it was heard in.
    private func heard(_ clip: RequestForOwner.Clip) -> String? {
        guard let at = clip.at else { return nil }
        let zone = calendar.atZone(clip.timeZone).timeZone
        let day =
            calendar.dayOf(at, zone: clip.timeZone) == calendar.dayOf(life.now(), zone: nil)
            ? "today" : at.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated))
        return day + " at " + at.clock(in: zone)
    }

    /// Moment card: 44 pt Play disc (plays strictly on tap), full-brightness readable transcript, progress bar while
    /// playing, and Speed + Another moment side by side. Opens on the same latest clip `VoicesList` plays.
    private func moment(_ requestForOwner: RequestForOwner) -> some View {
        let index = (requestForOwner.latestVoiceClipIndex + clip) % requestForOwner.clips.count
        let shown = requestForOwner.clips[index].trimmed()
        let nextMoment: (() -> Void)? = requestForOwner.clips.count > 1 ? { clip += 1 } : nil
        return ReadAlong(
            source: .init(shown),
            isDimmedBeforePlay: false,
            isVoiceCard: true,
            anotherMoment: nextMoment
        )
        .id("\(requestForOwner.ref)-\(index)")
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
    }

    private func answers(_ requestForOwner: RequestForOwner) -> some View {
        // Cream only when Life has a guess (person, TV, or stranger); never cream on "Who is this?" (SHARED-RULES §10).
        let guessed = requestForOwner.voiceGuessedOption
        let rest = requestForOwner.options.filter { option in
            if option == guessed { return false }
            // On "Who is this?" (no guess), the Ask Life field ("Say who it is") replaces a "Someone else" pill.
            if guessed == nil, option.id == RequestForOwner.VoiceOptionID.thisIs { return false }
            return true
        }
        return VStack(spacing: Metrics.Spacing.s) {
            if let guessed {
                pill(
                    requestForOwner.voiceDisplayLabel(for: guessed, isPrimary: true), .filled,
                    size: .large, id: guessed.id
                ) { answer(requestForOwner, guessed.id) }
            }
            // Quiet options two to a row, stacking cleanly at accessibility Dynamic Type sizes.
            PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                ForEach(rest, id: \.id) { option in
                    pill(
                        requestForOwner.voiceDisplayLabel(for: option, isPrimary: false), .quiet,
                        size: .row, id: option.id
                    ) { answer(requestForOwner, option.id) }
                }
            }
            if let mediaNote = requestForOwner.voiceMediaNote {
                Text(mediaNote)
                    .font(.threadCaption)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .padding(.top, Metrics.Spacing.xs)
            }
        }
    }

    private func answer(_ requestForOwner: RequestForOwner, _ id: String) {
        if id == AppPillID.skip {
            skip(requestForOwner.ref)
            return
        }
        if id == requestForOwner.namingOption?.id {
            life.startNaming(requestForOwner)
            return
        }
        tapped = id
        let option = requestForOwner.options.first { $0.id == id }
        let who =
            id == RequestForOwner.VoiceOptionID.isThem
            ? (requestForOwner.suggestedParty.map { $0.isOwner ? "You" : $0.name } ?? option?.label)
            : option.map { requestForOwner.voiceDisplayLabel(for: $0, isPrimary: false) }
        let confirmedTitle = requestForOwner.voiceToastTitle(forOptionID: id) ?? who
        let target = life.pairedLife
        let previousShowing = showing
        Task {
            await life.answerNaming(requestForOwner, option.flatMap(requestForOwner.answer), who: who, for: target)
            notifyVoiceAnswer(
                previousShowing: previousShowing, ref: requestForOwner.ref, confirmedTitle: confirmedTitle)
        }
    }

    private func pickVoiceCandidate(_ party: Party, on ownerRequest: RequestForOwner) {
        let who = party.isOwner ? "You" : party.name
        let target = life.pairedLife
        Task {
            await answerVoiceNaming(
                ownerRequest, request: ownerRequest.answer(naming: .person(party.ref)), who: who, for: target)
        }
    }

    private func createVoiceCandidate(_ name: String, on ownerRequest: RequestForOwner) {
        let target = life.pairedLife
        Task {
            await answerVoiceNaming(
                ownerRequest, request: ownerRequest.answer(naming: .name(name)), who: name, for: target)
        }
    }

    private func submitTypedVoiceName(for target: PairedLife?) async -> Bool {
        guard let active = current, life.cards.naming == active.ref,
            let (ownerRequest, request, who) = life.cards.typedName(among: life.people.value),
            ownerRequest.ref == active.ref
        else { return false }
        await answerVoiceNaming(ownerRequest, request: request, who: who, for: target)
        return true
    }

    private func answerVoiceNaming(
        _ ownerRequest: RequestForOwner, request: AnswerRequest?, who: String, for target: PairedLife?
    ) async {
        let previousShowing = showing
        await life.answerNaming(ownerRequest, request, who: who, for: target)
        notifyVoiceAnswer(previousShowing: previousShowing, ref: ownerRequest.ref, confirmedTitle: who)
    }

    /// Posts a brief confirmation toast with Undo via `ToastHost` for both single voices and walks.
    /// Confirmed answers use per-answer copy; offline queued answers never claim to have landed.
    private func notifyVoiceAnswer(previousShowing: Showing, ref: String, confirmedTitle: String?) {
        let isConfirmed = life.state(of: .answer(ref: ref)).isConfirmed(isSend: false)
        let isQueued = life.cards.isQueued(ref)
        guard isConfirmed || isQueued else { return }
        let target = life.pairedLife
        if isConfirmed {
            guard let title = confirmedTitle, !title.isEmpty else { return }
            toasts?.post(
                Toast(
                    mark: .tick,
                    isDone: true,
                    title: title,
                    action: Toast.Action(label: GlanceCopy.undo) {
                        Task {
                            await life.undo(ref, for: target)
                            restoreAfterUndo(previousShowing, ref: ref)
                        }
                    }
                ),
                about: .voiceNamed,
                stay: .seconds(3.5)
            )
        } else {
            toasts?.post(
                Toast(
                    mark: .clock,
                    isDone: false,
                    title: UICopy.queuedToast,
                    action: Toast.Action(label: GlanceCopy.undo) {
                        life.cancelQueued(ref)
                        restoreAfterUndo(previousShowing, ref: ref)
                    }
                ),
                about: .voiceNamed,
                stay: .seconds(3.5)
            )
        }
    }

    /// Restores the voice after Undo: resumes a walk at that voice, or reopens the single voice.
    private func restoreAfterUndo(_ previous: Showing, ref: String) {
        switch previous {
        case .walk(let walk): show(.walk(walk))
        case .one, .list: show(.one(ref))
        }
    }

    private func queuedLabel(_ ownerRequest: RequestForOwner) -> String? {
        if let named = life.cards.namedVoices.first(where: { $0.ref == ownerRequest.ref }) { return named.who }
        guard let entry = life.cards.queued.entry(for: ownerRequest.ref) else { return nil }
        if let name = entry.request.name, !name.isEmpty { return name }
        guard let id = entry.request.options.first,
            let option = ownerRequest.options.first(where: { $0.id == id })
        else { return nil }
        return ownerRequest.voiceDisplayLabel(for: option, isPrimary: false)
    }

    private func pill(
        _ title: String, _ kind: PillStyle.Kind, size pillSize: PillStyle.Size, id: String,
        action: @escaping () -> Void
    ) -> some View {
        // The tapped pill spins while Life takes it, then turns done for the moment before the next voice; the others
        // fade and wait.
        let isMine = tapped == id
        let isDone: Bool = if case .succeeded = self.action { isMine } else { false }
        let isWaiting = (isRunning || isDone) && !isMine
        return Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if isDone { Glyph(.tick, size: 14).accessibilityHidden(true) }
                Text(title).font(.bodyStrong).accessibleLineLimit().minimumScaleFactor(Self.pillMinimumScale)
            }
        }
        .answerPill(kind, size: pillSize, isBusy: isRunning && isMine, isDone: isDone, isDimmed: isWaiting)
        .identified(AID.voicesAnswer(id))
    }

    /// The people to pick from; the Ask Life field below is where he types or says the name.
    private func naming(_ requestForOwner: RequestForOwner) -> some View {
        let (suggested, others, newName) = life.cards.namingPeople(for: requestForOwner, among: life.people.value)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            pill(GlanceCopy.back, .quiet, size: .row, id: "back") { life.cards.naming = nil }
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in pickVoiceCandidate(party, on: requestForOwner) },
                create: { name in createVoiceCandidate(name, on: requestForOwner) }
            )
        }
    }
}
