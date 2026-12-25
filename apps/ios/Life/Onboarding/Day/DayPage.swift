import LifeUI
import SwiftUI

/// How a page of the phone's setup comes and goes, set by the flow for every part of it.
struct DayPresence: Equatable {
    var isShown = true
    var direction = 1
}

extension EnvironmentValues {
    @Entry var dayPresence = DayPresence()
}

extension View {
    /// The `order`th part of the page: each arrives after the one before, and leaves after it too.
    func dayPart(_ order: Int) -> some View { modifier(DayPart(order: order)) }
}

private struct DayPart: ViewModifier {
    let order: Int
    @Environment(\.dayPresence) private var presence

    func body(content: Content) -> some View {
        content.stageElement(isPresented: presence.isShown, order: order, direction: presence.direction)
            // On its way out it takes no tap: a second one would act on the page before.
            .allowsHitTesting(presence.isShown)
    }
}

/// Two pages of one step: the first leaves part by part before the next arrives, as steps do. While `id` stays, its
/// page follows `value`; on its way out it keeps the one it had, so `content` picks its page from that alone.
struct DaySwap<ID: Hashable, Value, Content: View>: View {
    let id: ID
    let value: Value
    @ViewBuilder let content: (Value) -> Content
    @Environment(\.dayPresence) private var presence
    @State private var held: (id: ID, value: Value)?
    @State private var isIn = true

    var body: some View {
        let shown = held ?? (id, value)
        let stays = shown.id == id
        content(stays ? value : shown.value)
            .environment(
                \.dayPresence,
                DayPresence(
                    isShown: presence.isShown && isIn && stays, direction: presence.isShown ? 1 : presence.direction)
            )
            .id(shown.id)
            .task(id: id) { await swap() }
    }

    private func swap() async {
        guard let was = held, was.id != id else {
            (held, isIn) = (held ?? (id, value), true)
            return
        }
        isIn = false
        do {
            try await Task.sleep(for: Motion.onboardingTimings[.stageExit] ?? .zero)
            held = (id, value)
            try await Task.sleep(for: Motion.onboardingTimings[.stageHidden] ?? .zero)
            isIn = true
        } catch {}
    }
}

/// One page of the phone's setup: its picture, what it gives, and what to do. Its picture stays while a state of the
/// same page changes: only the words are exchanged.
struct DayPage<Picture: View, Middle: View, Foot: View>: View {
    let title: String
    var lead = ""
    /// The moment is off for now: its picture steps back.
    var isDim = false
    /// Many states share its picture: a short lead keeps the room of a long one, so the picture stays where it is.
    var isSteady = false
    @ViewBuilder let picture: Picture
    @ViewBuilder let middle: Middle
    @ViewBuilder let foot: Foot
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Lines end where they were set to, until large text needs the room.
    private func lines(_ words: String) -> String {
        typeSize > .xLarge ? words.replacing("\n", with: " ") : words
    }

    var body: some View {
        // What doesn't fit scrolls; the foot stays reachable.
        ViewThatFits(in: .vertical) {
            column(isTall: true)
            ScrollView { column(isTall: false) }
                .scrollIndicators(.hidden)
                .scrollEdgeEffectStyle(.soft, for: .vertical)
                .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) {
                    // Outside the column, so it brings the column's own edges.
                    footBar.padding(.horizontal, Metrics.gutter).frame(maxWidth: Metrics.Day.column)
                }
        }
        .motion(Motion.onboardingStep, value: title)
    }

    private func column(isTall: Bool) -> some View {
        VStack(spacing: Metrics.Spacing.l) {
            picture
                .opacity(isDim ? Metrics.Opacity.dim : 1)
                .saturation(isDim ? 0 : 1)
                .frame(maxWidth: .infinity, minHeight: Metrics.Day.picture, maxHeight: isTall ? .infinity : nil)
                .dayPart(0)
            VStack(spacing: Metrics.Spacing.s) {
                if !title.isEmpty {
                    Text(lines(title)).font(.onboardingTitle).foregroundStyle(Palette.fg)
                        .accessibilityAddTraits(.isHeader)
                        .id(title).appears(Motion.words, reduced: Motion.replaces)
                        .dayPart(1)
                }
                ZStack(alignment: .top) {
                    if isSteady { Text(verbatim: " \n ").font(.onboardingLead).hidden() }
                    if !lead.isEmpty {
                        Text(lines(lead)).font(.onboardingLead).foregroundStyle(Palette.muted)
                            .frame(maxWidth: Metrics.Day.lead)
                            .id(lead).appears(Motion.words, reduced: Motion.replaces)
                            .dayPart(2)
                    }
                }
            }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            middle.dayPart(3)
            if isTall { footBar }
        }
        .padding(.horizontal, Metrics.gutter)
        .frame(maxWidth: Metrics.Day.column)
        .frame(maxWidth: .infinity, maxHeight: isTall ? .infinity : nil)
    }

    private var footBar: some View {
        VStack(spacing: Metrics.Spacing.xs) { foot }
            .frame(maxWidth: .infinity, minHeight: Metrics.Day.foot, alignment: .top)
            .dayPart(4)
    }
}

extension DayPage where Middle == EmptyView {
    init(
        title: String, lead: String = "", isDim: Bool = false, isSteady: Bool = false,
        @ViewBuilder picture: () -> Picture, @ViewBuilder foot: () -> Foot
    ) {
        self.init(
            title: title, lead: lead, isDim: isDim, isSteady: isSteady, picture: picture, middle: { EmptyView() },
            foot: foot)
    }
}

/// The page works by itself: what it waits for, in a few words.
struct DayWait: View {
    let words: String

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Spinner(size: .small)
            Text(words).font(.body15).foregroundStyle(Palette.muted)
        }
        .frame(minHeight: PillStyle.Size.large.rawValue)
        .accessibilityElement(children: .combine)
    }
}

/// Keeps its room while it is not there.
struct Kept: ViewModifier {
    let isShown: Bool

    func body(content: Content) -> some View {
        content.opacity(isShown ? 1 : 0).allowsHitTesting(isShown).accessibilityHidden(!isShown)
    }
}

/// The page's one button.
struct DayButton: View {
    let title: String
    var isBusy = false
    let act: () -> Void

    var body: some View {
        Button(title, action: act)
            .buttonStyle(.pill(.filled, isBusy: isBusy))
            .accessibilityIdentifier(AID.dayAct)
    }
}

/// Two quieter ways in one row; one under the other where the words need it.
struct DayQuietPair<Ways: View>: View {
    @ViewBuilder let ways: Ways

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.l) { ways }
            VStack(spacing: Metrics.Spacing.xs) { ways }
        }
    }
}

/// The quieter way beside it.
struct DayQuiet: View {
    let title: String
    let act: () -> Void

    var body: some View { QuietChip(title: title, action: act).accessibilityIdentifier(AID.dayQuiet) }
}
