import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// Direct-to-deck voice naming flow (Proposal A, 25 Dec 2026):
/// - Opens straight into the first waiting voice (or `initialRef`) with no list hop.
/// - Centered counter (`1 of 7`) in `.principal` with `Skip` alone on the right so nothing crops.
/// - Clean swipeable moment card (`1 / 3` dots + arrows, live word highlight, no progress bar, no speed pill, no
///   mystery muted preceding text).
/// - Zero dead-ends: guessed voices get one big primary pill + quiet exits; unguessed voices ("Who is this?") get
///   likely face chips + a `+ Name someone` chip right beside them, opening a focused search-and-create sheet. Typing
///   or dictating in the bottom bar also names the current voice directly.
/// - A moment that is someone else's is taken out ("Different voice") and waits under the card ("Put back"); the answer
///   goes to the moments kept, and the one left out comes back as its own voice.
/// - Zero confirmation toasts: tactile in-place confirmation + haptic + fluid card transition straight to the next voice.
struct VoicesFullScreenContent: View {
    private static let pillMinimumScale: CGFloat = 0.7
    private static let clipTrimLimit = 220
    private static let settledDisc: CGFloat = 56

    let presentationID: UUID
    /// Optional voice ref to start on (from a deep link); nil starts at the first open voice.
    var initialRef: String?

    @State private var walk: CardWalk?
    @State private var singleQueuedRef: String?
    @State private var clipIndex = 0
    @State private var takenOut = TakenOutVoices()
    /// The option ID tapped last: spins while Life takes it, then shows calm sage tick before advancing.
    @State private var tappedOptionID: String?
    /// The candidate party ref tapped last on `PersonChips`: shows calm sage tick before advancing.
    @State private var selectedPartyRef: String?
    @State private var confirmedTick = 0
    @State private var settledBloom = false

    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.calendar) private var calendar
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.dismiss) private var dismiss

    private var asks: [RequestThreadItem] { cards.voiceAsks }
    private var openRefs: [String] { asks.map(\.ref) }

    /// The voice currently on stage, or nil once every voice in the deck is answered or skipped.
    private var current: RequestForOwner? {
        if let queuedRef = singleQueuedRef, cards.isQueued(queuedRef) {
            return cards.ask(queuedRef)?.requestForOwner
        }
        guard let activeWalk = resolvedWalk else { return nil }
        let isOpen = { (ref: String) in openRefs.contains(ref) }
        let ref = isOpen(activeWalk.ref) ? activeWalk.ref : activeWalk.next(isOpen: isOpen)?.ref
        return ref.flatMap { id in asks.first { $0.ref == id }?.requestForOwner }
    }

    private var resolvedWalk: CardWalk? {
        if let walk { return walk }
        return makeInitialWalk(from: openRefs)
    }

    private var walkCounter: String? {
        guard let activeWalk = resolvedWalk, openRefs.count > 1 else { return nil }
        return activeWalk.counter
    }

    private var action: ActionState<ActionProof> { current.map { life.state(of: .answer(ref: $0.ref)) } ?? .idle }
    private var isRunning: Bool { action.isRunning }
    private var isAnswered: Bool { action.isConfirmed(isSend: false) }

    var body: some View {
        Group {
            if let ownerRequest = current {
                PageShell(
                    centerLabel: walkCounter,
                    hasTrailing: !cards.isQueued(ownerRequest.ref),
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
                    allVoicesNamedView
                        .appears(Motion.replaces)
                }
            }
        }
        .motion(Motion.standard, value: current?.ref)
        .haptic(.success, trigger: confirmedTick)
        .onAppear {
            seedDeck()
            if let ref = current?.ref { forgetEarlierAnswer(ref) }
            cards.registerOpenedAsk(id: presentationID)
            cards.changeOpenedAsk(id: presentationID, current.map { .open($0.ref) } ?? .clear)
            life.voiceNameTypedHandler = (
                id: presentationID,
                handle: { words, target in await submitTypedVoiceName(words, for: target) }
            )
        }
        .task { await life.refreshPeople() }
        .onChange(of: openRefs) { _, refs in
            if let queuedRef = singleQueuedRef, !cards.isQueued(queuedRef) {
                singleQueuedRef = nil
            }
            if let active = walk {
                let updated = active.adding(refs)
                walk = refs.contains(updated.ref) ? updated : updated.next(isOpen: refs.contains)
            } else if !refs.isEmpty {
                walk = makeInitialWalk(from: refs)
            }
        }
        .onChange(of: current?.ref) { previous, ref in
            if let previous, cards.naming == previous { cards.naming = nil }
            playback.stop()
            (clipIndex, takenOut, tappedOptionID, selectedPartyRef) = (0, TakenOutVoices(), nil, nil)
            if let ref { forgetEarlierAnswer(ref) }
            cards.changeOpenedAsk(id: presentationID, ref.map { .open($0) } ?? .clear)
        }
        .onDisappear {
            let isStillMounted = door?.fieldPages.contains { $0.what.askID == presentationID } ?? false
            guard !isStillMounted else { return }
            playback.stop()
            if life.voiceNameTypedHandler?.id == presentationID { life.voiceNameTypedHandler = nil }
            cards.closeOpenedAsk(id: presentationID)
        }
    }

    // MARK: Deck navigation

    private func seedDeck() {
        if let initialRef, !openRefs.contains(initialRef), cards.isQueued(initialRef) {
            singleQueuedRef = initialRef
            return
        }
        if walk == nil {
            walk = makeInitialWalk(from: openRefs)
        }
    }

    private func makeInitialWalk(from refs: [String]) -> CardWalk? {
        guard !refs.isEmpty else { return nil }
        let ordered: [String] =
            if let initialRef, refs.contains(initialRef) {
                [initialRef] + refs.filter { $0 != initialRef }
            } else {
                refs
            }
        return CardWalk(ordered, isOpen: { _ in true })
    }

    private func skipButton(_ ref: String) -> some View {
        Button(UICopy.skip) { skip(ref) }
            .font(.lineStrong)
            .foregroundStyle(Palette.fg)
            .identified(AID.voicesAnswer(AppPillID.skip))
    }

    private func skip(_ ref: String) {
        playback.stop()
        guard let active = resolvedWalk,
            let next = active.next(isOpen: { $0 != ref && openRefs.contains($0) })
        else {
            Motion.animate(Motion.standard) {
                walk = nil
                singleQueuedRef = nil
            }
            return
        }
        Motion.animate(Motion.standard) { walk = next }
    }

    private func forgetEarlierAnswer(_ ref: String) {
        if case .succeeded = life.state(of: .answer(ref: ref)) { life.forget(.answer(ref: ref)) }
    }

    // MARK: Settled empty state

    private var allVoicesNamedView: some View {
        VStack(spacing: Metrics.Spacing.l) {
            ZStack {
                Ripple(Palette.ok, once: settledBloom)
                    .frame(width: Self.settledDisc, height: Self.settledDisc)
                Circle()
                    .fill(Palette.ok.opacity(Metrics.Opacity.wash))
                    .frame(width: Self.settledDisc, height: Self.settledDisc)
                Glyph(.tick, size: 22)
                    .foregroundStyle(Palette.ok)
            }
            .scaleEffect(settledBloom ? 1 : 0.8)
            .opacity(settledBloom ? 1 : 0)
            .motion(Motion.allSetBloom, value: settledBloom)

            VStack(spacing: Metrics.Spacing.xs) {
                Text("All voices named")
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                Text("Nothing left waiting right now.")
                    .font(.line)
                    .foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)

            Button(PhoneCopy.backToChat) { dismiss() }
                .buttonStyle(.pill(.quiet))
                .padding(.top, Metrics.Spacing.s)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, Metrics.Spacing.xxl)
        .onAppear { settledBloom = true }
        .onDisappear { settledBloom = false }
    }

    // MARK: Context pane (title, single context line, swipeable clip card)

    private func voiceContextPane(_ ownerRequest: RequestForOwner) -> some View {
        let out = leftOut(of: ownerRequest)
        let kept = moments(of: ownerRequest).filter { !$0.clip.isOf(out) }
        let total = ownerRequest.clips.count
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(ownerRequest.voiceQuestion(keptCount: kept.count, totalCount: total))
                    .font(.profileName)
                    .foregroundStyle(Palette.fg)
                    .contentTransition(.numericText())
                    .fixedSize(horizontal: false, vertical: true)

                let subtitle = contextSubtitle(ownerRequest)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let why = ownerRequest.voiceGuessReason {
                    Text(why)
                        .font(.line)
                        .foregroundStyle(Palette.ai)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, Metrics.Spacing.optical)
                }
            }

            if !kept.isEmpty {
                let isQueued = cards.isQueued(ownerRequest.ref)
                VoiceClipPager(
                    moments: kept,
                    leftOutCount: total - kept.count,
                    isLocked: isQueued,
                    index: $clipIndex,
                    canTakeOut: { !isQueued && ownerRequest.canTakeOut($0.clip, leftOut: out) },
                    takeOut: { takeOut($0, of: ownerRequest) },
                    putBack: { putBack(on: ownerRequest) },
                    onStopPlayback: { playback.stop() }
                )
            }
        }
        .allowsHitTesting(!isRunning && !isAnswered)
    }

    /// Single quiet context line: "Cedar Roasters · 3 conversations · Today at 16:24".
    private func contextSubtitle(_ ownerRequest: RequestForOwner) -> String {
        let latest = ownerRequest.latestVoiceClip
        let when = latest.flatMap(heard)
        return [latest?.conversation, ownerRequest.voiceConversationCountLine, when]
            .compactMap { $0?.isEmpty == false ? $0 : nil }
            .joined(separator: " · ")
    }

    /// Newest clip first so `1 / N` is always the most recent moment. Each keeps its place on the card as its id, so
    /// taking one out never makes another look new.
    private func moments(of ownerRequest: RequestForOwner) -> [VoiceMoment] {
        let latest = ownerRequest.latestVoiceClipIndex
        let all = ownerRequest.clips.enumerated().map {
            VoiceMoment(id: $0.offset, clip: $0.element.trimmed(to: Self.clipTrimLimit))
        }
        return all.filter { $0.id == latest } + all.filter { $0.id != latest }
    }

    // MARK: Taking a voice out

    /// The voices left out of this card's answer: his taps, or what his kept answer holds while it waits to be sent.
    private func leftOut(of ownerRequest: RequestForOwner) -> [String] {
        if let kept = cards.queued.entry(for: ownerRequest.ref) {
            return ownerRequest.voicesLeftOut(kept.request.excludeVoices ?? [])
        }
        guard takenOut.ref == ownerRequest.ref else { return [] }
        return ownerRequest.voicesLeftOut(takenOut.voices)
    }

    private func takeOut(_ moment: VoiceMoment, of ownerRequest: RequestForOwner) {
        let out = leftOut(of: ownerRequest)
        guard let voice = moment.clip.voiceKey, ownerRequest.canTakeOut(moment.clip, leftOut: out) else { return }
        let before = moments(of: ownerRequest).filter { !$0.clip.isOf(out) }
        let staying = before.filter { !$0.clip.isOf([voice]) }
        // The next moment kept takes its place; the one before it, when it was the last.
        let place = before.prefix { $0.id != moment.id }.filter { !$0.clip.isOf([voice]) }.count
        Motion.animate(Motion.rise) {
            takenOut = TakenOutVoices(ref: ownerRequest.ref, voices: out + [voice])
            clipIndex = min(place, staying.count - 1)
        }
    }

    /// Puts back the voice taken out last, and shows it.
    private func putBack(on ownerRequest: RequestForOwner) {
        var out = leftOut(of: ownerRequest)
        guard let voice = out.popLast() else { return }
        let kept = moments(of: ownerRequest).filter { !$0.clip.isOf(out) }
        Motion.animate(Motion.rise) {
            takenOut = TakenOutVoices(ref: ownerRequest.ref, voices: out)
            clipIndex = kept.firstIndex { $0.clip.isOf([voice]) } ?? 0
        }
    }

    /// "Today at 16:24" or "Wed at 16:24", in the zone it was heard in.
    private func heard(_ clip: RequestForOwner.Clip) -> String? {
        guard let at = clip.at else { return nil }
        let zone = calendar.atZone(clip.timeZone).timeZone
        let day =
            calendar.dayOf(at, zone: clip.timeZone) == calendar.dayOf(life.now(), zone: nil)
            ? "Today" : at.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated))
        return day + " at " + at.clock(in: zone)
    }

    // MARK: Actions pane (primary guess OR likely chips + Name someone, plus quiet exits)

    private func voiceActionsPane(_ ownerRequest: RequestForOwner) -> some View {
        let isQueued = cards.isQueued(ownerRequest.ref)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if isQueued {
                QueuedAnswerView(
                    chosenLabel: queuedLabel(ownerRequest),
                    isSending: cards.isSavingQueued(ownerRequest.ref) || isRunning,
                    cancelID: AID.askCancelQueued(ownerRequest.ref)
                ) {
                    tappedOptionID = nil
                    selectedPartyRef = nil
                    Motion.animate { life.cancelQueued(ownerRequest.ref) }
                }
                .appears(Motion.fade)
            } else {
                if ownerRequest.voiceGuessedOption == nil, ownerRequest.namingOption != nil {
                    let likely = ownerRequest.likelyPeople.filter { !$0.isOwner }.prefix(5)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text("Likely people")
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                        PersonChips(
                            people: [.owner] + likely,
                            selectedRef: selectedPartyRef,
                            nameSomeone: { openNameSheet(for: ownerRequest) }
                        ) { party in
                            pickVoiceCandidate(party, on: ownerRequest, leavingOut: leftOut(of: ownerRequest))
                        }
                    }
                }

                answers(ownerRequest)
            }

            if case .failed(let failure, _) = action {
                Text(failure.line(sends: false))
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.askFailure(ownerRequest.ref))
            }
        }
        .allowsHitTesting(!isRunning && !isAnswered)
    }

    private func answers(_ requestForOwner: RequestForOwner) -> some View {
        let guessed = requestForOwner.voiceGuessedOption
        let out = leftOut(of: requestForOwner)
        let keptCount = out.isEmpty ? nil : requestForOwner.clips.filter { !$0.isOf(out) }.count
        // Read off the whole card, so the pills stay put while he takes moments out.
        let hasTakeOut = requestForOwner.clips.contains { requestForOwner.canTakeOut($0, leftOut: []) }
        let rest = requestForOwner.options.filter { option in
            if option == guessed { return false }
            // "Different voice" on the clip does this better; it stays only where Life hears one voice in every clip.
            if hasTakeOut, option.id == RequestForOwner.VoiceOptionID.differentPeople { return false }
            // On "Who is this?" (no guess), the "+ Name someone" chip right beside likely people replaces a duplicate
            // "Someone else" pill below.
            if guessed == nil, option.id == RequestForOwner.VoiceOptionID.thisIs { return false }
            return true
        }
        return VStack(spacing: Metrics.Spacing.s) {
            if let guessed {
                pill(
                    requestForOwner.voiceDisplayLabel(for: guessed, isPrimary: true, keptCount: keptCount), .filled,
                    size: .large, id: guessed.id
                ) { answer(requestForOwner, guessed.id) }
            }
            PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                ForEach(rest, id: \.id) { option in
                    pill(
                        requestForOwner.voiceDisplayLabel(for: option, isPrimary: false), .quiet,
                        size: .row, id: option.id
                    ) { answer(requestForOwner, option.id) }
                }
            }
        }
    }

    private func openNameSheet(for ownerRequest: RequestForOwner) {
        playback.stop()
        Task { await life.refreshPeople() }
        // Read now: the card may leave the stage while the sheet is up, and his pick is for what he saw.
        let out = leftOut(of: ownerRequest)
        door?.open(
            .voiceNamePicker(
                VoiceNamePickerPresentation(
                    requestForOwner: ownerRequest,
                    pick: { party in pickVoiceCandidate(party, on: ownerRequest, leavingOut: out) },
                    create: { name in createVoiceCandidate(name, on: ownerRequest, leavingOut: out) }
                )),
            zoom: .system
        )
    }

    private func answer(_ requestForOwner: RequestForOwner, _ id: String) {
        if id == AppPillID.skip {
            skip(requestForOwner.ref)
            return
        }
        if id == requestForOwner.namingOption?.id {
            openNameSheet(for: requestForOwner)
            return
        }
        tappedOptionID = id
        let option = requestForOwner.options.first { $0.id == id }
        let who =
            id == RequestForOwner.VoiceOptionID.isThem
            ? (requestForOwner.suggestedParty.map { $0.isOwner ? "You" : $0.name } ?? option?.label)
            : option.map { requestForOwner.voiceDisplayLabel(for: $0, isPrimary: false) }
        let target = life.pairedLife
        let request = option.flatMap(requestForOwner.answer)?.leavingOut(leftOut(of: requestForOwner))
        Task {
            await life.answerNaming(requestForOwner, request, who: who, for: target)
            if life.state(of: .answer(ref: requestForOwner.ref)).isConfirmed(isSend: false) {
                confirmedTick += 1
            } else {
                tappedOptionID = nil
            }
        }
    }

    private func pickVoiceCandidate(_ party: Party, on ownerRequest: RequestForOwner, leavingOut out: [String]) {
        selectedPartyRef = party.ref
        let who = party.isOwner ? "You" : party.name
        let target = life.pairedLife
        Task {
            await life.answerNaming(
                ownerRequest, ownerRequest.answer(naming: .person(party.ref))?.leavingOut(out), who: who, for: target)
            if life.state(of: .answer(ref: ownerRequest.ref)).isConfirmed(isSend: false) {
                confirmedTick += 1
            } else {
                selectedPartyRef = nil
            }
        }
    }

    private func createVoiceCandidate(_ name: String, on ownerRequest: RequestForOwner, leavingOut out: [String]) {
        let target = life.pairedLife
        Task {
            await life.answerNaming(
                ownerRequest, ownerRequest.answer(naming: .name(name))?.leavingOut(out), who: name, for: target)
            if life.state(of: .answer(ref: ownerRequest.ref)).isConfirmed(isSend: false) {
                confirmedTick += 1
            }
        }
    }

    /// Names the current voice directly when the owner types or dictates a name in the persistent bottom bar.
    private func submitTypedVoiceName(_ rawWords: String, for target: PairedLife?) async -> Bool {
        let trimmed = rawWords.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let active = current, active.namingOption != nil else { return false }
        let out = leftOut(of: active)
        let allPeople = people.value?.sections(kind: .people, query: "").flatMap(\.rows).map(\.party) ?? []
        let match = (active.namingSuggestions + allPeople).first {
            $0.name.localizedCaseInsensitiveCompare(trimmed) == .orderedSame
        }
        if let match {
            await life.answerNaming(
                active, active.answer(naming: .person(match.ref))?.leavingOut(out),
                who: match.isOwner ? "You" : match.name, for: target)
        } else {
            await life.answerNaming(
                active, active.answer(naming: .name(trimmed))?.leavingOut(out), who: trimmed, for: target)
        }
        if life.state(of: .answer(ref: active.ref)).isConfirmed(isSend: false) {
            confirmedTick += 1
        }
        return true
    }

    private func queuedLabel(_ ownerRequest: RequestForOwner) -> String? {
        if let named = cards.namedVoices.first(where: { $0.ref == ownerRequest.ref }) { return named.who }
        guard let entry = cards.queued.entry(for: ownerRequest.ref) else { return nil }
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
        let isMine = tappedOptionID == id
        let isDone: Bool = if case .succeeded = self.action { isMine } else { false }
        let isWaiting = (isRunning || isDone || selectedPartyRef != nil) && !isMine
        return Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if isDone {
                    Glyph(.tick, size: 14)
                        .foregroundStyle(kind == .filled ? Palette.on : Palette.ok)
                        .accessibilityHidden(true)
                        .transition(.scale.combined(with: .opacity))
                }
                Text(title).font(.bodyStrong).accessibleLineLimit().minimumScaleFactor(Self.pillMinimumScale)
                    .contentTransition(.opacity)
            }
        }
        .answerPill(kind, size: pillSize, isBusy: isRunning && isMine, isDone: isDone, isDimmed: isWaiting)
        .identified(AID.voicesAnswer(id))
    }
}

// MARK: - Swipeable Moment Card

/// One clip of a voice card, under its place on the card.
private struct VoiceMoment: Identifiable {
    let id: Int
    let clip: RequestForOwner.Clip
}

/// The voices he took out of one card, in the order he did; they never apply to another card.
private struct TakenOutVoices {
    var ref: String?
    var voices: [String] = []
}

/// Where the next moment comes from and the last one goes. A reference, because a view being removed keeps the values it
/// was last drawn with: it would leave the way of the move before this one.
private final class MomentCourse {
    private(set) var entry = CGSize.zero
    private(set) var exit = CGSize.zero

    func set(entry: CGSize, exit: CGSize) { (self.entry, self.exit) = (entry, exit) }
}

private struct MomentTravel: Transition {
    let course: MomentCourse

    func body(content: Content, phase: TransitionPhase) -> some View {
        content
            .offset(away(in: phase))
            .opacity(phase.isIdentity ? 1 : 0)
    }

    private func away(in phase: TransitionPhase) -> CGSize {
        switch phase {
        case .willAppear: course.entry
        case .identity: .zero
        case .didDisappear: course.exit
        }
    }
}

private struct VoiceClipPager: View {
    private static let dotSize: CGFloat = 6
    private static let activeDotWidth: CGFloat = 18
    private static let pagerButtonSize: CGFloat = 28
    private static let travel: CGFloat = 24

    /// The moments kept, never empty.
    let moments: [VoiceMoment]
    let leftOutCount: Int
    /// His answer waits to be sent: what is left out is settled.
    let isLocked: Bool
    @Binding var index: Int
    let canTakeOut: (VoiceMoment) -> Bool
    let takeOut: (VoiceMoment) -> Void
    let putBack: () -> Void
    let onStopPlayback: () -> Void

    @State private var dragOffset: CGFloat = 0
    @State private var course = MomentCourse()
    @State private var moves = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var safeIndex: Int { min(max(0, index), max(0, moments.count - 1)) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            momentCard
            if leftOutCount > 0 { leftOutStrip.appears() }
        }
        .haptic(.selection, trigger: moves)
    }

    private var momentCard: some View {
        let moment = moments[safeIndex]
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ReadAlong(
                source: .init(moment.clip),
                isDimmedBeforePlay: false,
                isVoiceCard: true,
                transcriptFont: .threadBody,
                wordRowSpacing: 4
            )
            .offset(x: reduceMotion ? 0 : dragOffset)
            .id(moment.id)
            .transition(clipTransition)

            if moments.contains(where: canTakeOut) {
                QuietChip("Different voice") { takeOutShown() }
                    .disabled(!canTakeOut(moment))
                    .identified(AID.voicesTakeOut)
                    // Under the words, past Play.
                    .padding(.leading, Metrics.tapTarget + Metrics.Spacing.m)
                    .appears(Motion.fade)
            }

            if moments.count > 1 { pagerRow.appears(Motion.fade) }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
        .clipped()
        .contentShape(.rect)
        .gesture(moments.count > 1 ? swipeGesture : nil)
    }

    private var pagerRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.compact) {
                ForEach(Array(moments.enumerated()), id: \.element.id) { i, _ in
                    Button {
                        go(to: i)
                    } label: {
                        Capsule()
                            .fill(i == safeIndex ? Palette.fg : Palette.muted.opacity(0.35))
                            .frame(
                                width: i == safeIndex ? Self.activeDotWidth : Self.dotSize,
                                height: Self.dotSize
                            )
                            .padding(.vertical, Metrics.Spacing.s)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Moment \(i + 1) of \(moments.count)")
                }
            }
            .motion(Motion.rise, value: safeIndex)

            Spacer(minLength: 0)

            HStack(spacing: Metrics.Spacing.xs) {
                Text("\(safeIndex + 1) / \(moments.count)")
                    .font(.metaStrong)
                    .monospacedDigit()
                    .foregroundStyle(Palette.muted)
                    .contentTransition(.numericText())

                pagerArrow(isNext: false, isDisabled: safeIndex == 0, label: "Previous moment") {
                    go(to: safeIndex - 1)
                }
                pagerArrow(isNext: true, isDisabled: safeIndex >= moments.count - 1, label: "Next moment") {
                    go(to: safeIndex + 1)
                }
            }
        }
    }

    /// What he took out, quiet under the card it came from, with the way back.
    private var leftOutStrip: some View {
        HStack(spacing: Metrics.Spacing.zero) {
            Text("\(leftOutCount) left out")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .contentTransition(.numericText())
                .padding(.leading, Metrics.Spacing.l)
                .padding(.trailing, isLocked ? Metrics.Spacing.l : Metrics.Spacing.zero)
            if !isLocked {
                QuietChip(title: "Put back") { putBackLast() }
                    .identified(AID.voicesPutBack)
            }
        }
        .frame(minHeight: Metrics.tapTarget)
        .pillFill(Palette.tint)
    }

    private var clipTransition: AnyTransition {
        if reduceMotion { return Motion.fade }
        let travels = AnyTransition(MomentTravel(course: course))
        return .asymmetric(insertion: travels.animation(Motion.rise), removal: travels.animation(Motion.leave))
    }

    /// The moment sinks towards "left out" as the next one comes in from its side.
    private func takeOutShown() {
        onStopPlayback()
        let isLast = safeIndex == moments.count - 1
        course.set(
            entry: CGSize(width: isLast ? -Self.travel : Self.travel, height: 0),
            exit: CGSize(width: 0, height: Self.travel))
        moves += 1
        takeOut(moments[safeIndex])
    }

    /// It rises back from "left out" to its place.
    private func putBackLast() {
        onStopPlayback()
        course.set(entry: CGSize(width: 0, height: Self.travel), exit: CGSize(width: 0, height: -Self.travel))
        moves += 1
        putBack()
    }

    private var swipeGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .local)
            .onChanged { value in
                guard abs(value.translation.width) > abs(value.translation.height) else { return }
                let dx = value.translation.width
                let atStart = safeIndex == 0 && dx > 0
                let atEnd = safeIndex == moments.count - 1 && dx < 0
                dragOffset = (atStart || atEnd) ? dx * 0.22 : dx * 0.65
            }
            .onEnded { value in
                let dx = value.translation.width
                let predicted = value.predictedEndTranslation.width
                if (dx < -44 || predicted < -90), safeIndex < moments.count - 1 {
                    dragOffset = 0
                    go(to: safeIndex + 1)
                } else if (dx > 44 || predicted > 90), safeIndex > 0 {
                    dragOffset = 0
                    go(to: safeIndex - 1)
                } else {
                    Motion.animate(Motion.thumbHome) { dragOffset = 0 }
                }
            }
    }

    private func go(to target: Int) {
        let clamped = min(max(0, target), moments.count - 1)
        guard clamped != safeIndex else { return }
        onStopPlayback()
        let way = clamped > safeIndex ? Self.travel : -Self.travel
        course.set(entry: CGSize(width: way, height: 0), exit: CGSize(width: -way, height: 0))
        Motion.animate(Motion.rise) {
            index = clamped
        }
    }

    private func pagerArrow(isNext: Bool, isDisabled: Bool, label: String, action: @escaping () -> Void)
        -> some View
    {
        Button(action: action) {
            Glyph(.back, size: 13)
                .rotationEffect(.degrees(isNext ? 180 : 0))
                .foregroundStyle(Palette.fg)
                .opacity(isDisabled ? 0.25 : 0.85)
                .frame(width: Self.pagerButtonSize, height: Self.pagerButtonSize)
                .background(Palette.fg.opacity(Metrics.Opacity.wash), in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .accessibilityLabel(label)
    }
}

// MARK: - Focused Search & Create Sheet (presented via OutsideThread)

struct VoiceNamePickerPresentation {
    let requestForOwner: RequestForOwner
    let pick: @MainActor (Party) -> Void
    let create: @MainActor (String) -> Void
}

struct VoiceNamePickerSheet: View {
    private static let closeButtonSize: CGFloat = 34
    private static let clearButtonSize: CGFloat = 24

    let presentation: VoiceNamePickerPresentation
    let close: () -> Void

    @State private var query = ""
    @FocusState private var isSearchFocused: Bool
    @Environment(ReadStore<PeopleList>.self) private var people

    private var filtered: (suggested: [Party], others: [Party], newName: String?) {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        var seen = Set<String>()
        let everyone = (people.value?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { !$0.isOwner && seen.insert($0.ref).inserted }
        let suggested = presentation.requestForOwner.namingSuggestions.filter {
            !$0.isOwner && (words.isEmpty || $0.name.localizedCaseInsensitiveContains(words))
        }
        let suggestedRefs = Set(suggested.map(\.ref))
        let others = everyone.filter { !suggestedRefs.contains($0.ref) }
        let hasExactMatch = (suggested + others).contains {
            $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame
        }
        return (suggested, others, words.isEmpty || hasExactMatch ? nil : words)
    }

    var body: some View {
        let list = filtered
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack {
                Text("Who is this?")
                    .font(.header)
                    .foregroundStyle(Palette.fg)
                Spacer(minLength: 0)
                Button(action: close) {
                    Glyph(.close, size: 15)
                        .foregroundStyle(Palette.fg)
                        .frame(width: Self.closeButtonSize, height: Self.closeButtonSize)
                        .background(Palette.tint, in: .circle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Close")
            }

            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.search, size: 15)
                    .foregroundStyle(Palette.muted)
                TextField("Type a name…", text: $query)
                    .font(.body15)
                    .foregroundStyle(Palette.fg)
                    .focused($isSearchFocused)
                    .submitLabel(.done)
                    .onSubmit { submitTyped(list) }
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Glyph(.close, size: 12)
                            .foregroundStyle(Palette.muted)
                            .frame(width: Self.clearButtonSize, height: Self.clearButtonSize)
                            .background(Palette.fg.opacity(Metrics.Opacity.wash), in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear")
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .frame(minHeight: Metrics.tapTarget)
            .background(Palette.tint, in: .capsule)

            ScrollView {
                PersonPickList(
                    suggested: list.suggested,
                    others: list.others,
                    newName: list.newName,
                    pick: { party in
                        close()
                        presentation.pick(party)
                    },
                    create: { name in
                        close()
                        presentation.create(name)
                    }
                )
                .padding(.bottom, Metrics.Spacing.l)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .padding(.horizontal, Metrics.gutter)
        .padding(.top, Metrics.Spacing.l)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Palette.raised)
        .onAppear { isSearchFocused = true }
    }

    private func submitTyped(_ list: (suggested: [Party], others: [Party], newName: String?)) {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        close()
        if let exact = (list.suggested + list.others).first(where: {
            $0.name.localizedCaseInsensitiveCompare(words) == .orderedSame
        }) {
            presentation.pick(exact)
        } else {
            presentation.create(words)
        }
    }
}
