import LifeUI
import LifeWire
import SwiftUI

/// What he can do with a draft, one row under its bubble on his side, the same on every page: a trash discards it, the
/// pencil lets him write in it, the sparkle asks Life to change it, and Send, the one word, is filled in its network's
/// colour. Where the draft stands picks the row (`DraftBarState.controls`): Stop while Life writes, Try again once it did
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
    /// What Life is doing to the draft while it rewrites it, beside Stop.
    var step = Self.rewriting
    /// Send names who it goes to: Life only guesses it, or nothing else on the page says it.
    var isMessageEdit = false
    var namesRecipient = false
    /// Life did not take his last change or discard: why, the draft standing as it was.
    var notice: String?
    /// Why Send can't go now; nil: it can. Every other answer works all the same.
    let whyNotSend: String?
    /// Why an option (Send or `moreMenu`) is disabled (e.g. unavailable bound proof); nil when allowed.
    var whyNotOption: (RequestForOwner.Option) -> String? = { _ in nil }
    let now: Date
    let pick: (RequestForOwner.Option) -> Void
    var later: () -> Void = { /* no Later in a chat */  }
    /// His hand edit; nil where the draft has no words to edit.
    var edit: (() -> Void)?
    /// Life changes it on his words; nil where Life can't.
    var change: (() -> Void)?
    /// Off while he already does that, or while Life is out of reach.
    var canEdit = true
    var canDiscard = true
    var canChange = true
    var stop: () -> Void = { /* nothing is being written */  }
    /// Opens the chat in its network's app, to look whether it went.
    var check: (() -> Void)?
    /// He is editing its words in the field: the field's send is the one primary, so this Send waits (it would send the
    /// words as stored, not his edit).
    var isEditing = false

    static let rewriting = "Rewriting your draft…"
    /// The most of the row its step takes: Stop always stands beside it.
    private static let stepRoom: CGFloat = 260

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
            if let line {
                Text(line.words).font(.line).foregroundStyle(line.isTrouble ? Palette.flag : Palette.muted)
                    .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(AID.askFailure(ref))
                    .appears(Motion.fade)
            }
            if !state.controls.isEmpty {
                // One container, no closer than they stand: neighbours never melt into each other.
                GlassEffectContainer(spacing: Metrics.Spacing.zero) {
                    RightFlow(spacing: Metrics.Spacing.zero, lineSpacing: Metrics.Spacing.zero) {
                        if state == .redrafting {
                            rewritingStep.appears(
                                .asymmetric(insertion: Motion.fade, removal: .opacity.animation(Motion.yields)))
                        }
                        ForEach(state.controls, id: \.self) { control(for: $0).appears(Motion.fade) }
                    }
                }
                .padding(.vertical, -DraftPill.margin)
                .appears(Motion.fade)
            }
            if showsQuietRow {
                RightFlow(spacing: Metrics.Spacing.l, lineSpacing: Metrics.Spacing.zero) { quietRow }
                    .appears(Motion.fade)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .motion(Motion.standard, value: state)
        .motion(Motion.standard, value: line?.words)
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

    private var line: (words: String, isTrouble: Bool)? {
        switch state {
        case .notSent(let why): (words: why, isTrouble: true)
        case .open(let failure?): (words: failure, isTrouble: true)
        case .mayHaveGone: (words: PhoneCopy.mayHaveGoneLine(destination.network ?? "Mail"), isTrouble: true)
        case .later(let until?): (words: LaterWords.backLine(until, now: now), isTrouble: false)
        case .open(nil), .busy: (notice ?? whyNotSend).map { (words: $0, isTrouble: notice != nil) }
        case .writing, .redrafting, .later(nil), .sending, .done: nil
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
        case .discard:
            if let discard = answers.discard {
                mark(.trash, discard.label) { pick(discard) }.disabled(isBusy || !canDiscard)
                    .accessibilityIdentifier(AID.askAnswer(ref, discard.id))
            }
        case .edit:
            if let edit {
                mark(.pencil, "Edit the words", act: edit).disabled(isBusy || !canEdit)
                    .accessibilityIdentifier(AID.draftEdit(ref))
            }
        case .change:
            if let change {
                mark(.sparkle, "Ask Life to change it", act: change).disabled(isBusy || !canChange)
                    .accessibilityIdentifier(AID.draftChange(ref))
            }
        case .send:
            send(
                isMessageEdit
                    ? (namesRecipient ? "Approve edit · \(destination.name)" : "Approve edit")
                    : (namesRecipient ? destination.sendLabel : "Send"))
        case .tryAgain: send(PhoneCopy.tryAgain)
        case .check:
            if let check {
                Button("Check in \(NetworkName.app(destination.network ?? "Mail"))", action: check)
                    .buttonStyle(DraftPill())
                    .accessibilityIdentifier(AID.askAnswer(ref, "check"))
            }
        }
    }

    private func mark(_ glyph: Glyph.Mark, _ label: String, act: @escaping () -> Void) -> some View {
        Button(action: act) { Glyph(glyph, size: Metrics.Spacing.l) }
            .buttonStyle(DraftPill(isRound: true)).accessibilityLabel(label)
    }

    @ViewBuilder private func send(_ label: String) -> some View {
        if let option = answers.send {
            let optionWhy = whyNotOption(option)
            Button(label) { pick(option) }
                .buttonStyle(DraftPill(filled: look))
                .disabled(whyNotSend != nil || optionWhy != nil || isBusy || isEditing)
                .accessibilityIdentifier(AID.askAnswer(ref, option.id))
                .accessibilityHint(optionWhy ?? (namesRecipient ? "" : destination.sentTo))
        }
    }

    // MARK: Later, and what else the card offers

    private var showsQuietRow: Bool {
        guard context == .card || context == .matter else { return false }
        return switch state {
        case .open, .notSent, .busy: answers.hasLater || (context == .card && (answers.closes != nil || !more.isEmpty))
        case .writing, .redrafting, .later, .sending, .done, .mayHaveGone: false
        }
    }

    /// The asker's own answers that send nothing, its Drop last; "No reply needed" stands in the row itself.
    private var more: [RequestForOwner.Option] {
        let menu = answers.menu.filter { $0.id != answers.closes?.id }
        return menu.filter { !answers.isDrop($0) } + answers.others + menu.filter { answers.isDrop($0) }
    }

    @ViewBuilder private var quietRow: some View {
        if context == .card {
            if !more.isEmpty { moreMenu }
            if let closes = answers.closes {
                quiet(closes.label, option: closes.id) { pick(closes) }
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

/// One of a draft's answers: a small glass capsule inside its 44 pt target (the owner, 23 Dec 2026), the bars' own
/// glass, or Send's in the network's colour. The glass answers his touch itself. Off, its words dim and Send's colour
/// goes, never the glass's opacity (glass fades to a flat pane).
struct DraftPill: ButtonStyle {
    static let margin = (Metrics.tapTarget - Metrics.chip) / 2
    var filled: ChatLook?
    /// A mark alone, in a circle: all but Send (the owner, 23 Dec 2026).
    var isRound = false
    /// A whole screen's answer, its label as wide as its place (`TranslationReviewOverlay`).
    var isLarge = false
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(isLarge ? .bodyStrong : .lineStrong).accessibleLineLimit(1, accessibility: 1)
            .foregroundStyle(isEnabled ? filled?.text ?? Palette.fg : Palette.muted)
            .padding(.horizontal, isRound ? Metrics.Spacing.zero : Metrics.Spacing.content)
            .frame(minWidth: Metrics.chip, minHeight: isLarge ? Metrics.askDisc : Metrics.chip)
            .glassEffect(glass.interactive(isEnabled), in: .capsule)
            .glassEffectTransition(.materialize)
            .motion(Motion.standard, value: isEnabled)
            // The room a round mark's target keeps around it, so every gap in the row is the same.
            .padding(.leading, isRound || isLarge ? Metrics.Spacing.zero : Self.margin)
            .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget).contentShape(.rect)
    }

    private var glass: Glass {
        guard isEnabled, let filled else { return .bar }
        return .regular.tint(filled.sentTint)
    }
}
