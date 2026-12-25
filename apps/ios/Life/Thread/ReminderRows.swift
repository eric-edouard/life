import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// His reminders where the thread names them, one row each, one open at a time: a ring to answer, one he set or changed,
/// those he asked for (`docs/design/2026-12-23-reminders`). Every time is the store's, never the model's.
struct ReminderRows: View {
    let reminders: [ThreadWireEntry.Reminder]
    let thread: LifeThread
    /// One ring under its own words: two pills until he answers, then its row.
    var isAlone = false
    /// Nothing was said since: a change can still be taken back.
    var isLatest = false
    @State private var open: ReminderRow.Open?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            ForEach(reminders, id: \.id) { reminder in
                ReminderRow(
                    reminder: reminder, thread: thread, isAlone: isAlone, isLatest: isLatest, open: $open
                )
                .appears(Motion.arrivesRow, reduced: Motion.fadeInOnly)
            }
        }
        .motion(Motion.standard, value: open)
        .haptic(.impact(weight: .light), trigger: open) { _, new in new != nil }
    }
}

/// Several rings with nothing said between them, as one message.
struct RingsTogether: View {
    let rings: [ThreadEntry]
    let thread: LifeThread
    @Environment(LifeReachability.self) private var reachability

    private var reminders: [ThreadWireEntry.Reminder] { rings.compactMap(\.reminder) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let line = reminders.waitingLine(now: reachability.now()) {
                Text(line).font(.threadBody).foregroundStyle(Palette.fg).contentTransition(.opacity)
                    .motion(Motion.standard, value: line)
            }
            ReminderRows(reminders: reminders, thread: thread)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One reminder: how it stands and what he can do about it, unfolded under it.
struct ReminderRow: View {
    /// What is unfolded, under which reminder.
    struct Open: Equatable {
        enum Part { case actions, later }
        let id: String
        let part: Part
    }

    private static let ring: CGFloat = 30
    private static let ringWidth: CGFloat = 2.5
    private static let closedAngle = 90.0
    private static let openAngle = 180.0

    let reminder: ThreadWireEntry.Reminder
    let thread: LifeThread
    let isAlone: Bool
    let isLatest: Bool
    @Binding var open: Open?
    @Environment(LifeReachability.self) private var reachability
    @Environment(CaptureStore.self) private var capture
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var sending: ReminderAnswer.Word?
    /// As it stood when a tap could not be saved: said until it changes.
    @State private var failed: ThreadWireEntry.Reminder?

    private var part: Open.Part? { open?.id == reminder.id ? open?.part : nil }
    private var isWaiting: Bool { reminder.state == .waiting }
    private var isStruck: Bool { reminder.state == .done || reminder.state == .stopped }
    private var canUndo: Bool { reminder.undo == true && (reminder.state != .set || isLatest) }
    private var canUnfold: Bool { !isWaiting && !isStruck }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !(isAlone && isWaiting) { row }
            if isWaiting {
                if part != nil {
                    moments.appears(Motion.fade)
                } else if isAlone {
                    pair {
                        pill(UICopy.later) { show(.later) }
                        pill(GlanceCopy.done, kind: .filled, isBusy: sending == .done) { answer(.done) }
                    }
                }
            } else if part == .actions {
                actions.appears(Motion.fade)
            }
            if failed == reminder {
                Text("Couldn’t save it. Try again.").font(.threadCaption).foregroundStyle(Palette.muted)
            }
        }
        .padding(.bottom, part == nil && !(isAlone && isWaiting) ? Metrics.Spacing.zero : Metrics.Spacing.s)
        .motion(Motion.standard, value: reminder)
        .disabled(sending != nil)
        .onChange(of: reminder.state) {
            if part != nil { open = nil }
        }
    }

    private var row: some View {
        HStack(spacing: Metrics.Spacing.m) {
            if isWaiting {
                Button {
                    answer(.done)
                } label: {
                    mark
                }
                .buttonStyle(.plain).accessibilityLabel("\(GlanceCopy.done): \(reminder.title)")
            } else {
                mark
            }
            if canUnfold {
                Button {
                    if thread.changedReminder?.reminder.id == reminder.id {
                        Motion.animate { thread.changedReminder = nil }
                    } else {
                        show(part == nil ? .actions : nil)
                    }
                } label: {
                    words
                }
                .buttonStyle(.plain)
                .accessibilityValue(part == nil ? UICopy.collapsed : UICopy.expanded)
                .accessibilityHint("Stop or change it")
            } else {
                words
            }
            if isWaiting {
                trailing(UICopy.later) { show(part == nil ? .later : nil) }
            } else if canUndo {
                // A ring Life skipped: the same Undo, asked as his doubt.
                trailing(reminder.skipped == nil ? GlanceCopy.undo : "Not done?") { answer(.undo) }
            }
        }
        .frame(minHeight: Metrics.listRow)
    }

    @ViewBuilder private var mark: some View {
        switch reminder.state {
        case .waiting:
            Circle().strokeBorder(Palette.fg, lineWidth: Self.ringWidth)
                .frame(width: Self.ring, height: Self.ring)
                .overlay { if sending == .done { Spinner(size: .small) } }
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.rect)
        case .done:
            Glyph(.tick, size: Self.ring / 2).foregroundStyle(Palette.on)
                .frame(width: Self.ring, height: Self.ring).background(Palette.ok, in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .accessibilityHidden(true)
        default: ItemDisc(face: nil, icon: .clock).frame(minWidth: Metrics.tapTarget)
        }
    }

    /// A closed row is one line per text; unfolding it, an accessibility type size or why Life didn't ring shows all.
    private var closedLines: Int? { part == nil && !typeSize.isAccessibilitySize && reminder.skipped == nil ? 1 : nil }

    private var words: some View {
        HStack(spacing: Metrics.Spacing.s) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(reminder.title).font(.rowTitle).strikethrough(isStruck)
                    .foregroundStyle(isStruck ? Palette.muted : Palette.fg)
                    .lineLimit(closedLines)
                if let line = reminder.rowLine(now: reachability.now()) {
                    Text(line).font(.line).foregroundStyle(Palette.muted).contentTransition(.opacity)
                        .lineLimit(closedLines)
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            if canUnfold, !canUndo {
                Glyph(.fold, size: 18).foregroundStyle(Palette.muted)
                    .rotationEffect(.degrees(part == nil ? Self.closedAngle : Self.openAngle))
                    .accessibilityHidden(true)
            }
        }
        .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private func trailing(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.bodyStrong).foregroundStyle(Palette.fg)
                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget, alignment: .trailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain).fixedSize().accessibilityLabel("\(title): \(reminder.title)")
    }

    private var actions: some View {
        pair {
            pill(GlanceCopy.stop, isBusy: sending == .stop) { answer(.stop) }
            pill("Change") {
                show(nil)
                say(.change)
            }
        }
    }

    /// Later asks when, in place; another time is said in the field.
    private var moments: some View {
        let offered = ReminderMoment.offered(now: reachability.now())
        return VStack(spacing: Metrics.Spacing.s) {
            pair { ForEach(offered.prefix(2)) { moment($0) } }
            pair {
                ForEach(offered.dropFirst(2)) { moment($0) }
                pill("Another time") { say(.when) }
            }
        }
    }

    private func moment(_ moment: ReminderMoment) -> some View {
        pill(moment.title) { answer(.later, at: moment.at) }
    }

    /// Two equal pills side by side, one over the other at accessibility sizes.
    private func pair(@ViewBuilder _ pills: () -> some View) -> some View {
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout { pills() }
    }

    private func pill(
        _ title: String, kind: PillStyle.Kind = .quiet, isBusy: Bool = false, action: @escaping () -> Void
    ) -> some View {
        Button(title, action: action).buttonStyle(.pill(kind, size: .row, isBusy: isBusy))
            .accessibilityLabel("\(title): \(reminder.title)")
    }

    /// The field asks about it: his next words are the answer.
    private func say(_ asks: LifeThread.ChangedReminder.Question) {
        Motion.animate { thread.changedReminder = LifeThread.ChangedReminder(reminder, asks: asks) }
    }

    private func show(_ part: Open.Part?) { open = part.map { Open(id: reminder.id, part: $0) } }

    private func answer(_ word: ReminderAnswer.Word, at: Date? = nil) {
        guard sending == nil else { return }
        (sending, failed) = (word, nil)
        // Answered by a tap, the field no longer asks about it.
        if thread.changedReminder?.reminder.id == reminder.id { thread.changedReminder = nil }
        Task {
            let isSaved = await thread.answerReminder(
                ReminderAnswer(word, to: reminder, at: at), paired: reachability.pairedLife)
            (sending, failed) = (nil, isSaved ? nil : reminder)
            guard isSaved else { return }
            if word == .done { Haptics.play(.success) }
            if word != .undo { await capture.notifier.answered(reminder: reminder.id) }
        }
    }
}
