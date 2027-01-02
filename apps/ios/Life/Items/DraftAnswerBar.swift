import LifeMessaging
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What he can do with a draft, one row under its bubble on his side, the same on every page: a trash discards it, the
/// pencil lets him write in it, the sparkle asks Life to change it, and Send, the one word, is filled in its network's
/// colour. Where the draft stands picks the row (`DraftBarState.controls`): Stop while Life writes, Something else while it
/// suggests what to write, Try again once it did
/// not go, the network's app once it may have. Under it, quieter and never in the chat, Later (Life's own return time
/// beside it), and on the card what else its asker offers. Which answer is which is the option's role, never its words
/// (`DraftAnswers`). Value inputs and closures only: the store and the send are `DraftCard`'s.
struct DraftAnswerBar: View {
    let ref: String
    let context: DraftView.Context
    let answers: DraftAnswers
    let destination: DraftDestination
    var look: ChatLook = .of(nil)
    let state: DraftBarState
    /// Its network has it.
    var isSent = false
    /// 5 s passed with no news from Life while sending: shows "Still working" where the edit icons were.
    var isStillWorking = false
    /// True on a remainder card (`remainderOf != nil`): suppresses Later and quick edits.
    var isRemainder = false
    /// How many messages of a multi-message draft are confirmed sent.
    var confirmed = 0
    /// What Life is doing to the draft while it rewrites it, beside Stop.
    var step = Self.rewriting
    /// Send names who it goes to: Life only guesses it, or nothing else on the page says it.
    var isMessageEdit = false
    var namesRecipient = false
    /// When Send would have it go; nil: at once.
    var sendAt: Date?
    /// Life did not take his last change or discard: why, the draft standing as it was.
    var notice: String?
    /// Why Send can't go now; nil: it can. Every other answer works all the same.
    let whyNotSend: String?
    /// What holds it is his to lift, here: its line keeps a button's height, so the button read late moves nothing.
    var keepsRecoveryRoom = false
    var recovery: SendRecovery?
    /// The message that stopped his Send, where the chat isn't on screen: said over the row, the sparkle turning to
    /// "Update draft" and Send to "Send anyway".
    var blockedBy: BlockedBy?
    /// Why an option (Send or `moreMenu`) is disabled (e.g. unavailable bound proof); nil when allowed.
    var whyNotOption: (RequestForOwner.Option) -> String? = { _ in nil }
    let now: Date
    let pick: (RequestForOwner.Option) -> Void
    /// His Cancel of a scheduled message.
    var unschedule: () -> Void = { /* nothing is scheduled */  }
    var later: () -> Void = { /* no Later in a chat */  }
    /// His hand edit; nil where the draft has no words to edit.
    var edit: (() -> Void)?
    /// Life changes it on his words; nil where Life can't.
    var change: (() -> Void)?
    /// Off while he already does that, or while Life is out of reach.
    var canEdit = true
    var canDiscard = true
    var canChange = true
    /// Life changes the draft for the message that stopped it.
    var updateDraft: () -> Void = { /* nothing stopped it */  }
    var stop: () -> Void = { /* nothing is being written */  }
    /// Nothing obvious to write: he lets it go, or says what it should be about himself.
    var dismiss: () -> Void = { /* nothing is suggested */  }
    var somethingElse: () -> Void = { /* nothing is suggested */  }
    /// Opens the chat in its network's app, to look whether it went.
    var check: (() -> Void)?
    /// He is editing its words in the field: the field's send is the one primary, so this Send waits (it would send the
    /// words as stored, not his edit).
    var isEditing = false
    /// The pencil or the sparkle, while the field does what it says: filled.
    var open: DraftBarState.Control?
    /// A message of his own takes this draft's place: the row says so where its answers stood.
    var aside: Aside?
    /// Every message of it shows: the row only keeps its room. Hidden here, not from outside, which would draw a new bar
    /// that no longer knows what stood in it.
    var isRested = false

    /// What stood when he tapped Send: it keeps its room while that answer runs and once it landed.
    @State private var stood: Stood?
    private struct Stood: Equatable {
        var state: DraftBarState
        var blockedBy: BlockedBy?
        var line: Line?
    }
    private struct Line: Equatable {
        let words: String
        let isTrouble: Bool
        /// What refused his last Send is his to lift, with Try again still there.
        var recovery: SendRecovery?
    }

    /// Its time came while it was on screen: Send means now.
    @State private var isPast = false
    /// He just scheduled it: Send ticks in its place for a moment, then gives way to Cancel and Send now.
    @State private var isTicking = false
    private static let tick: Duration = .seconds(1)

    enum Aside: Equatable {
        /// He writes it.
        case removedByYours
        /// It is on its way, or went.
        case replaced
        /// The card ended with it while he looks (`ThreadRequests.replacedInView`).
        case ended(String, isSent: Bool)

        var words: String {
            switch self {
            case .removedByYours: "Sending yours removes this draft"
            case .replaced: "Your message takes its place"
            case .ended(let line, _): line
            }
        }

        /// His own message in the place of draft `ref`, nil when none is.
        @MainActor static func replacing(_ ref: String, cards: ThreadRequests, messaging: MessagingStore) -> Self? {
            if let ended = cards.replacedInView(ref), let line = ended.ownMessageLine {
                return .ended(line, isSent: ended.ownMessage?.isSent == true)
            }
            return messaging.replacedDrafts[ref] == nil ? nil : .replaced
        }

        /// His words in that draft's place, as Life has them once it went.
        @MainActor static func ownWords(
            over ref: String, cards: ThreadRequests, messaging: MessagingStore
        ) -> DraftView.OwnMessage? {
            guard let aside = replacing(ref, cards: cards, messaging: messaging) else { return nil }
            let words = cards.replacedInView(ref)?.ownMessage?.words ?? messaging.replacedDrafts[ref]
            return words.map { .init(words: $0, isGoing: aside == .replaced) }
        }
    }

    /// What an `Aside` says, one cross-fading into the next where it stands.
    struct AsideLine: View {
        let aside: Aside?
        let ref: String
        var alignment = Alignment.topTrailing
        /// In a folded row's second line, not a row of buttons' room.
        var isInRow = false

        var body: some View {
            ZStack(alignment: alignment) {
                if let aside {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                        if case .ended(_, let isSent) = aside {
                            Glyph(isSent ? .tick : .clock, size: 12)
                                .foregroundStyle(isSent ? Palette.ok : Palette.muted).accessibilityHidden(true)
                        }
                        Text(aside.words).font(.line).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(alignment == .topTrailing ? .trailing : .leading)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(AID.draftFaded(ref))
                    }
                    .frame(minHeight: isInRow ? nil : Metrics.tapTarget - 2 * DraftPill.margin)
                    .id(aside.words)
                    .transition(.opacity)
                }
            }
            .motion(Motion.standard, value: aside)
        }
    }

    struct BlockedBy: Equatable {
        let by: String
        let text: String
        /// Life's read shows it on the card: that version's Send goes.
        let canSend: Bool
    }

    static let rewriting = "Rewriting your draft…"
    /// The most of the row its step takes: Stop always stands beside it.
    private static let stepRoom: CGFloat = 260

    var body: some View {
        answersView
            .heldOutOfSight(aside != nil || isRested)
            .overlay(alignment: .topTrailing) {
                AsideLine(aside: aside, ref: ref)
            }
            .motion(Motion.standard, value: aside)
            .task(id: goesAt) { await watchItsTime() }
            .onChange(of: state) { old, new in
                guard old == .sending, case .scheduled(let at, _, _) = new else {
                    isTicking = false
                    return
                }
                isTicking = true
                Haptics.play(.success)
                UIAccessibility.post(notification: .announcement, argument: ScheduleWords.goes(at, now: now))
            }
            .task(id: isTicking) { await endTick() }
            .onChange(of: isHeld ? nil : Stood(state: state, blockedBy: blockedBy, line: line), initial: true) {
                _, now in
                if let now { stood = now }
            }
    }

    private func watchItsTime() async {
        isPast = goesAt.map { $0 <= now } ?? false
        guard let goesAt, !isPast else { return }
        do { try await Task.sleep(for: .seconds(goesAt.timeIntervalSince(now))) } catch { return }
        isPast = true
    }

    private func endTick() async {
        guard isTicking else { return }
        do { try await Task.sleep(for: Self.tick) } catch { return }
        isTicking = false
    }

    private var answersView: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            if let when {
                Text(when).font(.line).foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                    .contentTransition(.opacity)
                    .accessibilityIdentifier(AID.draftWhen(ref))
                    .heldOutOfSight(sendingScheduled != nil)
                    .appears(Motion.fade)
            }
            if let blockedBy = shownBlock, showsBlock {
                VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                    Text("\(blockedBy.by) wrote in the meantime").font(.lineStrong).foregroundStyle(Palette.flag)
                    if !blockedBy.text.isEmpty {
                        Text(blockedBy.text).font(.line).foregroundStyle(Palette.fg).accessibleLineLimit(4)
                    }
                }
                .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(AID.askBlocked(ref))
                .heldOutOfSight(isHeld)
                .appears(Motion.fade)
            }
            if !row.controls.isEmpty {
                // One container, no closer than they stand: neighbours never melt into each other.
                GlassEffectContainer(spacing: Metrics.Spacing.zero) {
                    RightFlow(spacing: Metrics.Spacing.zero, lineSpacing: Metrics.Spacing.zero) {
                        if state == .redrafting {
                            rewritingStep.appears(
                                .asymmetric(insertion: Motion.fade, removal: .opacity.animation(Motion.yields)))
                        }
                        if saysStillWorking {
                            Text("Still working")
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                                .accessibleLineLimit(1)
                                .padding(.trailing, Metrics.Spacing.s)
                                .frame(minHeight: Metrics.tapTarget)
                                .appears(Motion.fade)
                        }
                        // "Still working" takes the room of the ones out of sight, so Send stays where it is.
                        ForEach(row.controls, id: \.self) { item in
                            if item.isSend || !saysStillWorking {
                                control(for: item)
                                    .stands(as: "answer: \(item)")
                                    .heldOutOfSight(isHeld && !item.isSend)
                                    .appears(Motion.fade)
                            }
                        }
                    }
                }
                .padding(.vertical, -DraftPill.margin)
                .appears(Motion.fade)
            }
            if showsQuietRow {
                RightFlow(spacing: Metrics.Spacing.l, lineSpacing: Metrics.Spacing.zero) { quietRow }
                    .heldOutOfSight(isHeld || state == .redrafting)
                    .appears(Motion.fade)
            }
            if let line = isHeld ? stood?.line : line {
                let holdsSend = keepsRecoveryRoom && !isHeld && row.controls.contains { $0.isSend }
                let way = line.recovery ?? (holdsSend ? recovery : nil)
                HStack(spacing: Metrics.Spacing.s) {
                    Text(line.words).font(.line).foregroundStyle(line.isTrouble ? Palette.flag : Palette.muted)
                        .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.askFailure(ref))
                    if let way { SendRecoveryButton(recovery: way).appears(Motion.fade) }
                }
                .frame(minHeight: holdsSend || way != nil ? Metrics.tapTarget : nil)
                .heldOutOfSight(isHeld)
                .appears(Motion.fade)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .motion(Motion.standard, value: state)
        .motion(Motion.standard, value: isStillWorking)
        .motion(Motion.standard, value: isTicking)
        .motion(Motion.standard, value: isPast)
        .motion(Motion.standard, value: line?.words)
        .motion(Motion.standard, value: blockedBy)
    }

    /// The rows keep their place while sending or confirmed, on every page, so nothing around the draft moves or resizes.
    private var isHeld: Bool { state == .sending || state == .done || isTicking }
    private var saysStillWorking: Bool { state == .sending && isStillWorking }
    private var shownBlock: BlockedBy? { isHeld ? stood?.blockedBy : blockedBy }
    /// While he still has the choice.
    private var showsBlock: Bool {
        switch row {
        case .open, .notSent, .busy: true
        case .writing, .suggesting, .redrafting, .partlySent, .later, .sending, .done, .mayHaveGone, .scheduled:
            false
        }
    }
    private var goesAt: Date? { if case .scheduled(let at, _, _) = state { at } else { sendAt } }
    /// His Send now of a scheduled one, on its way or gone: when it was to go, whose line keeps its room.
    private var sendingScheduled: Date? {
        if case .scheduled = state { return nil }
        guard isHeld, case .scheduled(let at, _, _)? = stood?.state else { return nil }
        return at
    }
    /// When it goes: the day before he approves it (the button says the time), the whole of it after.
    private var when: String? {
        let scheduled: Date? = if case .scheduled(let at, _, _) = state { at } else { sendingScheduled }
        if let at = scheduled {
            return isPast ? ScheduleWords.isDue : ScheduleWords.goes(at, now: now)
        }
        return switch row {
        case .open, .busy: isPast ? nil : sendAt.map { ScheduleWords.dayBefore($0, now: now) }
        default: nil
        }
    }
    /// The state whose buttons are laid out.
    private var row: DraftBarState {
        guard isHeld else { return state }
        guard case .notSent? = stood?.state else { return .open(failure: nil) }
        return stood?.state ?? .open(failure: nil)
    }

    /// Life's step, one cross-fading into the next, in the row that is already there: nothing moves.
    private var rewritingStep: some View {
        ZStack(alignment: .trailing) {
            ShimmerText(text: Text(step)).id(step).transition(.opacity)
        }
        .font(.line).accessibleLineLimit()
        .frame(maxWidth: Self.stepRoom, minHeight: Metrics.tapTarget, alignment: .trailing)
        .motion(Motion.standard, value: step)
        .accessibilityElement(children: .ignore).accessibilityLabel(step)
        .accessibilityAddTraits(.updatesFrequently)
    }

    // MARK: The one line

    private var line: Line? {
        switch state {
        case .notSent(let why, let address, let target):
            Line(
                words: why, isTrouble: true,
                recovery: address.map(SendRecovery.signInToGoogle) ?? target.map(SendRecovery.allowAutomation))
        case .partlySent(let why, _): Line(words: why, isTrouble: true)
        case .open(let failure?): Line(words: failure, isTrouble: true)
        case .mayHaveGone:
            confirmed > 0
                ? Line(
                    words:
                        "Message \(confirmed + 1) may have gone. Check \(NetworkName.app(destination.network ?? "Mail")).",
                    isTrouble: true
                )
                : Line(words: PhoneCopy.mayHaveGoneLine(destination.network ?? "Mail"), isTrouble: true)
        case .later(let until?): Line(words: LaterWords.backLine(until, now: now), isTrouble: false)
        case .scheduled(_, _, let failure): failure.map { Line(words: $0, isTrouble: true) }
        case .open(nil), .busy: (notice ?? whyNotSend).map { Line(words: $0, isTrouble: notice != nil) }
        case .writing, .suggesting, .redrafting, .later(nil), .sending, .done: nil
        }
    }

    // MARK: Discard, edit, change, Send

    private var busyOption: String? { if case .busy(let option) = state { option } else { nil } }
    private var isBusy: Bool { busyOption != nil }

    @ViewBuilder private func control(for control: DraftBarState.Control) -> some View {
        switch control {
        case .stop:
            Button(GlanceCopy.stop, action: stop).buttonStyle(DraftPill())
                .accessibilityIdentifier(AID.askAnswer(ref, "stop"))
        case .dismiss:
            mark(.trash, "Discard", act: dismiss).accessibilityIdentifier(AID.askAnswer(ref, "dismiss"))
        case .somethingElse:
            Button("Something else", action: somethingElse).buttonStyle(DraftPill()).disabled(!canChange)
                .accessibilityIdentifier(AID.askAnswer(ref, "something-else"))
        case .discard:
            if let discard = answers.discard {
                mark(.trash, discard.label) { pick(discard) }.disabled(isBusy || !canDiscard)
                    .accessibilityIdentifier(AID.askAnswer(ref, discard.id))
            }
        case .edit:
            if let edit {
                mark(.pencil, "Edit the words", isOn: open == .edit, act: edit).disabled(isBusy || !canEdit)
                    .accessibilityIdentifier(AID.draftEdit(ref))
            }
        case .change:
            if shownBlock != nil, change != nil {
                Button("Update draft", action: updateDraft).buttonStyle(DraftPill()).disabled(isBusy || !canChange)
                    .accessibilityIdentifier(AID.draftUpdate(ref))
            } else if let change {
                mark(.sparkle, "Ask Life to change it", isOn: open == .change, act: change).disabled(
                    isBusy || !canChange
                )
                .accessibilityIdentifier(AID.draftChange(ref))
            }
        case .send:
            send(
                shownBlock != nil
                    ? "Send anyway"
                    : isMessageEdit
                        ? (namesRecipient ? "Approve edit · \(destination.name)" : "Approve edit")
                        : scheduled(namesRecipient ? destination.sendLabel : "Send"))
        case .tryAgain: send(PhoneCopy.tryAgain)
        case .unschedule:
            Button("Cancel", action: unschedule).buttonStyle(DraftPill(isBusy: isCancelling))
                .disabled(isCancelling || !canEdit)
                .accessibilityLabel("Cancel the scheduled message")
                .accessibilityIdentifier(AID.askAnswer(ref, AnswerRequest.unscheduleTap))
        case .sendNow:
            if let option = answers.send {
                Button("Send now") { pick(option) }.buttonStyle(DraftPill())
                    .disabled(isCancelling || whyNotSend != nil || isEditing)
                    .accessibilityIdentifier(AID.askAnswer(ref, option.id))
                    .accessibilityHint(destination.sentTo)
            }
        case .check:
            if let check {
                Button("Check in \(NetworkName.app(destination.network ?? "Mail"))", action: check)
                    .buttonStyle(DraftPill())
                    .accessibilityIdentifier(AID.askAnswer(ref, "check"))
            }
        }
    }

    private var isCancelling: Bool { if case .scheduled(_, true, _) = state { true } else { false } }
    private func scheduled(_ label: String) -> String {
        goesAt.flatMap { isPast ? nil : ScheduleWords.send(label, at: $0) } ?? label
    }

    private func mark(
        _ glyph: Glyph.Mark, _ label: String, isOn: Bool = false, act: @escaping () -> Void
    ) -> some View {
        Button(action: act) { Glyph(glyph, size: Metrics.Spacing.l) }
            .buttonStyle(DraftPill(isRound: true, isOn: isOn)).accessibilityLabel(label)
            .accessibilityAddTraits(isOn ? .isSelected : [])
    }

    @ViewBuilder private func send(_ label: String) -> some View {
        if let option = answers.send {
            let optionWhy = whyNotOption(option)
            let isSendingHere = isHeld && state == .sending
            let isDoneHere = isTicking || (isHeld && state == .done && isSent)
            Button(label) { if !isHeld { pick(option) } }
                .buttonStyle(DraftPill(filled: look, isBusy: isSendingHere, isDone: isDoneHere))
                .disabled(
                    !isSendingHere && !isDoneHere
                        && (whyNotSend != nil || optionWhy != nil || isBusy || isEditing || blockedBy?.canSend == false)
                )
                .accessibilityIdentifier(AID.askAnswer(ref, option.id))
                .accessibilityHint(optionWhy ?? (namesRecipient ? "" : destination.sentTo))
        }
    }

    // MARK: Later, and what else the card offers

    private var showsQuietRow: Bool {
        guard context == .card || context == .matter else { return false }
        guard !isRemainder else { return false }
        return switch row {
        case .open, .notSent, .busy, .redrafting: answers.hasLater || answers.closes != nil || !more.isEmpty
        case .writing, .suggesting, .later, .sending, .done, .mayHaveGone, .partlySent, .scheduled: false
        }
    }

    /// The asker's own answers that send nothing, its Drop last; "No reply needed" stands in the row itself.
    private var more: [RequestForOwner.Option] {
        let menu = answers.menu.filter { $0.id != answers.closes?.id }
        return menu.filter { !answers.isDrop($0) } + answers.others + menu.filter { answers.isDrop($0) }
    }

    /// Extra non-outgoing answers shown directly as quiet words in `.matter` / inline thread context (up to two;
    /// more than two fold into `•••`, picked design `2026-12-25-thread-requests-vs-inline`).
    private var inlineExtras: [RequestForOwner.Option] {
        var list: [RequestForOwner.Option] = []
        if let closes = answers.closes { list.append(closes) }
        list.append(contentsOf: more)
        return list
    }

    @ViewBuilder private var quietRow: some View {
        if context == .card {
            if !more.isEmpty { moreMenu }
            if let closes = answers.closes {
                quiet(closes.label, option: closes.id) { pick(closes) }
            }
        } else if context == .matter {
            if inlineExtras.count <= 2, !inlineExtras.contains(where: { answers.isDrop($0) }) {
                ForEach(inlineExtras, id: \.id) { option in
                    let optionWhy = whyNotOption(option)
                    quiet(option.label, option: option.id) { pick(option) }
                        .disabled(optionWhy != nil)
                }
            } else {
                if !more.isEmpty { moreMenu }
                if let closes = answers.closes {
                    quiet(closes.label, option: closes.id) { pick(closes) }
                }
            }
        }
        if answers.hasLater {
            quiet(UICopy.later, option: OwnerRequestNotification.later, beside: answers.laterEffect(now: now), later)
        }
    }

    private func quiet(_ label: String, option: String, beside: String? = nil, _ act: @escaping () -> Void) -> some View
    {
        Button(action: act) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.compact) {
                if busyOption == option { Spinner(size: .small) }
                Text(label).font(.lineStrong)
                if let beside { Text(beside).font(.meta) }
            }
            .foregroundStyle(Palette.muted)
            .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isBusy)
        .accessibilityIdentifier(AID.askAnswer(ref, option))
    }

    private var moreMenu: some View {
        Menu {
            ForEach(more, id: \.id) { option in
                let optionWhy = whyNotOption(option)
                Button(role: answers.isDrop(option) ? .destructive : nil) {
                    pick(option)
                } label: {
                    Text(option.label)
                    if let subtitle = optionWhy ?? answers.effect(of: option, now: now) { Text(subtitle) }
                }
                .disabled(optionWhy != nil)
            }
        } label: {
            Text("•••").font(.lineStrong).foregroundStyle(Palette.muted)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
        }
        .disabled(isBusy)
        .accessibilityLabel(PhoneCopy.moreAnswers)
        .accessibilityIdentifier(AID.draftMore(ref))
    }
}

extension View {
    /// Gone from sight and from reach, its room kept: what stands around it stays put.
    /// Uses `hidden()` rather than `opacity(0)` so Liquid Glass pills inside `GlassEffectContainer` actually vanish.
    @ViewBuilder func heldOutOfSight(_ isHeld: Bool) -> some View {
        if isHeld {
            hidden().disabled(true).accessibilityHidden(true)
        } else {
            self
        }
    }
}
