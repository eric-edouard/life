import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI
import UIKit

extension EnvironmentValues {
    /// The system bar stands on the right (iPhone Duo): the thread and pages end near it, as the ask field does.
    @Entry var hasTrailingSideBar = false
    /// Whether `PageShell` is currently rendering its iPhone Duo open-landscape two-pane split (SHARED-RULES §9).
    @Entry var isDuoSplitPane = false
}

/// The scroll of a page pushed over the thread (Asks, Matters, People): full-bleed, so its content glides behind the
/// system's top bar and the persistent `AskField` (the system's soft scroll edge).
///
/// Supports the shared iPhone Duo card contract (SHARED-RULES §9) with one stable view tree (`PagePanesLayout`):
/// - Folded and open portrait: one column filling the available width inside safe-area and readable margins.
/// - Open landscape (when an `actions` pane is provided): left pane = question, context and proof; right pane =
///   outgoing words or decision with destination and all answers together.
/// - Because the view tree never swaps branches across rotation, child `@State` (including `SignInForm` and
///   in-progress picks) stays intact and scroll offsets map cleanly via `DuoCardLayout`.
/// Non-generic shell so `PageShell.Body` never embeds caller view types (`CardFullScreenView`, `MatterFullScreenView`,
/// etc.) into one deep `AttributeGraph` metadata chain (preventing Release iOS stack exhaustion on complex cards).
struct PageShell: View {
    var centerLabel: String?
    var trailingLabel: String?
    /// The page's first read runs with nothing to draw but what is already known: the spinner stands in the middle of
    /// the screen, over the scroll, and the sections that follow rise in (`arrivesAfterLoading`).
    private let isLoading: Bool
    private let hasActionsPane: Bool
    private let hasTrailing: Bool
    private let revealsWaitingDraft: Bool
    private let stackSpacing: CGFloat
    private let content: () -> AnyView
    private let actions: () -> AnyView
    private let trailing: () -> AnyView
    private let draftPillContent: (@escaping () -> Void) -> AnyView
    @State private var didLoad = false
    @State private var singlePosition = ScrollPosition()
    @State private var contextPosition = ScrollPosition()
    @State private var actionsPosition = ScrollPosition()
    @State private var containerSize: CGSize = .zero
    @State private var contextHeight: CGFloat = 0
    @State private var actionsHeight: CGFloat = 0
    @State private var scrollState = DuoCardLayout.ScrollState()
    /// Where the draft he edits ends, in the scroll that holds it.
    @State private var singleFoot: CGFloat?
    @State private var actionsFoot: CGFloat?
    @State private var singleMetrics: ScrollMetrics?
    @State private var actionsMetrics: ScrollMetrics?
    @State private var singleDraftFrame: CGRect?
    @State private var actionsDraftFrame: CGRect?
    @State private var draftReveal: PageDraftReveal
    @State private var isUserScrolling = false
    @State private var liveContextOffset: CGFloat = 0
    @State private var liveActionsOffset: CGFloat = 0
    @State private var pendingRestore: PendingScrollRestore?
    @State private var scrollRestoreTask: Task<Void, Never>?
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.isTopLayer) private var isTopLayer

    private enum PendingScrollRestore: Equatable {
        case toSplit(context: Double, actions: Double)
        case toSingle(y: Double, needsContextHeight: Bool)
    }

    fileprivate struct ScrollMetrics: Equatable {
        let offsetY: CGFloat
        let contentHeight: CGFloat
        let containerHeight: CGFloat
        let visibleHeight: CGFloat
    }

    /// Bottom padding tall enough that the last answer and its effect line scroll completely clear of the soft bottom edge.
    private var bottomClearance: CGFloat { Metrics.tapTarget + Metrics.Spacing.s }

    init<Content: View>(
        trailingLabel: String? = nil,
        isLoading: Bool = false,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.trailingLabel = trailingLabel
        self.isLoading = isLoading
        self.hasActionsPane = false
        self.hasTrailing = false
        self.revealsWaitingDraft = false
        self.stackSpacing = Metrics.Spacing.l
        _draftReveal = State(initialValue: PageDraftReveal(revealsDraft: false))
        self.content = { AnyView(content()) }
        self.actions = { AnyView(EmptyView()) }
        self.trailing = { AnyView(EmptyView()) }
        self.draftPillContent = { _ in AnyView(EmptyView()) }
    }

    init<Content: View, Trailing: View>(
        trailingLabel: String? = nil,
        hasTrailing: Bool = true,
        @ViewBuilder trailing: @escaping () -> Trailing,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.trailingLabel = trailingLabel
        self.isLoading = false
        self.hasActionsPane = false
        self.hasTrailing = hasTrailing && Trailing.self != EmptyView.self
        self.revealsWaitingDraft = false
        self.stackSpacing = Metrics.Spacing.l
        _draftReveal = State(initialValue: PageDraftReveal(revealsDraft: false))
        self.content = { AnyView(content()) }
        self.actions = { AnyView(EmptyView()) }
        self.trailing = { AnyView(trailing()) }
        self.draftPillContent = { _ in AnyView(EmptyView()) }
    }

    init<Content: View, Actions: View, Trailing: View>(
        centerLabel: String? = nil,
        trailingLabel: String? = nil,
        isLoading: Bool = false,
        hasActions: Bool = true,
        hasTrailing: Bool = true,
        revealsWaitingDraft: Bool = false,
        stackSpacing: CGFloat = Metrics.Spacing.l,
        @ViewBuilder trailing: @escaping () -> Trailing,
        @ViewBuilder content: @escaping () -> Content,
        @ViewBuilder actions: @escaping () -> Actions
    ) {
        self.centerLabel = centerLabel
        self.trailingLabel = trailingLabel
        self.isLoading = isLoading
        self.hasActionsPane = hasActions
        self.hasTrailing = hasTrailing && Trailing.self != EmptyView.self
        self.revealsWaitingDraft = revealsWaitingDraft
        self.stackSpacing = stackSpacing
        _draftReveal = State(initialValue: PageDraftReveal(revealsDraft: revealsWaitingDraft))
        self.content = { AnyView(content()) }
        self.actions = { AnyView(actions()) }
        self.trailing = { AnyView(trailing()) }
        self.draftPillContent = { _ in AnyView(EmptyView()) }
    }

    init<Content: View, Actions: View, Trailing: View, JumpPill: View>(
        trailingLabel: String? = nil,
        isLoading: Bool = false,
        hasActions: Bool = true,
        hasTrailing: Bool = true,
        revealsWaitingDraft: Bool = false,
        stackSpacing: CGFloat = Metrics.Spacing.l,
        @ViewBuilder trailing: @escaping () -> Trailing,
        @ViewBuilder content: @escaping () -> Content,
        @ViewBuilder actions: @escaping () -> Actions,
        @ViewBuilder draftPill: @escaping (@escaping () -> Void) -> JumpPill
    ) {
        self.trailingLabel = trailingLabel
        self.isLoading = isLoading
        self.hasActionsPane = hasActions
        self.hasTrailing = hasTrailing && Trailing.self != EmptyView.self
        self.revealsWaitingDraft = revealsWaitingDraft
        self.stackSpacing = stackSpacing
        _draftReveal = State(initialValue: PageDraftReveal(revealsDraft: revealsWaitingDraft))
        self.content = { AnyView(content()) }
        self.actions = { AnyView(actions()) }
        self.trailing = { AnyView(trailing()) }
        self.draftPillContent = { jump in AnyView(draftPill(jump)) }
    }

    private var isSplit: Bool {
        hasActionsPane
            && DuoCardLayout.isSplit(
                width: Double(containerSize.width),
                height: Double(containerSize.height),
                minWidth: Double(Metrics.duoSplitMinWidth),
                minHeight: Double(Metrics.duoSplitMinHeight)
            )
    }

    var body: some View {
        ScrollView(.vertical) {
            PagePanesLayout(
                isSplit: isSplit,
                columnSpacing: Metrics.Spacing.xl,
                stackSpacing: stackSpacing,
                fallbackWidth: max(0, containerSize.width),
                splitHeight: max(0, containerSize.height)
            ) {
                PagePaneScroll(
                    isSplit: isSplit,
                    hasTrailingSideBar: hasTrailingSideBar,
                    position: $contextPosition,
                    editedFoot: nil,
                    waitingDraftFrame: nil,
                    followsKeyboard: false,
                    measuredHeight: $contextHeight,
                    onMetrics: { metrics in
                        liveContextOffset = metrics.offsetY
                        if !isSplit {
                            if metrics.offsetY > 0.5 { contextPosition.scrollTo(y: 0) }
                            return
                        }
                        if pendingRestore != nil {
                            reapplyPendingRestoreIfReady(metrics: metrics)
                            return
                        }
                        scrollState.recordSplitScroll(pane: .context, offset: Double(metrics.offsetY))
                    },
                    content: content
                )

                if hasActionsPane {
                    PagePaneScroll(
                        isSplit: isSplit,
                        hasTrailingSideBar: hasTrailingSideBar,
                        position: $actionsPosition,
                        editedFoot: $actionsFoot,
                        waitingDraftFrame: $actionsDraftFrame,
                        followsKeyboard: isSplit,
                        measuredHeight: $actionsHeight,
                        onMetrics: { metrics in
                            liveActionsOffset = metrics.offsetY
                            actionsMetrics = metrics
                            if !isSplit {
                                if metrics.offsetY > 0.5 { actionsPosition.scrollTo(y: 0) }
                                return
                            }
                            if pendingRestore != nil {
                                reapplyPendingRestoreIfReady(metrics: metrics)
                                return
                            }
                            scrollState.recordSplitScroll(pane: .actions, offset: Double(metrics.offsetY))
                        },
                        onScrollPhase: { phase in
                            handleScrollPhase(phase, forSplitActions: true)
                        },
                        content: actions
                    )
                    .overlay(alignment: .bottom) { if isSplit { draftPill } }
                }
            }
            .padding(.leading, Metrics.Spacing.l)
            .padding(.trailing, hasTrailingSideBar ? Metrics.Spacing.xs : Metrics.Spacing.l)
            .padding(.top, isSplit ? Metrics.Spacing.zero : Metrics.Spacing.s)
            .padding(.bottom, isSplit ? Metrics.Spacing.zero : bottomClearance)
            .readsEditedDraftFoot($singleFoot)
            .readsWaitingDraftFrame($singleDraftFrame)
        }
        .scrollDisabled(isSplit)
        // Even a short page drags in single-column mode, so a drag down pulls the keyboard away, as on the thread.
        .scrollBounceBehavior(isSplit ? .basedOnSize : .always, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.immediately)
        .scrollPosition($singlePosition)
        .scrollsToBottomWithKeyboard($singlePosition, isEnabled: !isSplit, editedFoot: singleFoot)
        .onScrollPhaseChange { _, phase in
            handleScrollPhase(phase, forSplitActions: false)
        }
        .onScrollGeometryChange(for: ScrollMetrics.self) {
            ScrollMetrics(
                offsetY: max(0, $0.contentOffset.y + $0.contentInsets.top),
                contentHeight: $0.contentSize.height,
                containerHeight: $0.containerSize.height,
                visibleHeight: $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom
            )
        } action: { _, metrics in
            singleMetrics = metrics
            if isSplit {
                if metrics.offsetY > 0.5 { singlePosition.scrollTo(y: 0) }
                return
            }
            if pendingRestore != nil {
                reapplyPendingRestoreIfReady(metrics: metrics)
                return
            }
            scrollState.recordSingleScroll(Double(metrics.offsetY))
        }
        .overlay(alignment: .bottom) { if !isSplit { draftPill } }
        .overlay { if isLoading { PageLoading() } }
        .onChange(of: isLoading, initial: true) { _, loading in
            if loading { didLoad = true } else { revealDraftIfNeeded() }
        }
        .onChange(of: activeDraftGeometry, initial: true) { revealDraftIfNeeded() }
        .onChange(of: isTopLayer) { _, isTop in if isTop { revealDraftIfNeeded() } }
        .onChange(of: pendingRestore == nil) { _, settled in if settled { revealDraftIfNeeded() } }
        .environment(\.didPageLoad, didLoad)
        .environment(\.isDuoSplitPane, isSplit)
        .onGeometryChange(for: CGSize.self) {
            $0.size
        } action: { size in
            containerSize = size
        }
        .onChange(of: isSplit) { wasSplit, nowSplit in
            restoreScrollAfterRotation(wasSplit: wasSplit, nowSplit: nowSplit)
        }
        .onChange(of: contextHeight) { _, newHeight in
            guard !isSplit, newHeight > 0, case .toSingle(_, let needsHeight) = pendingRestore, needsHeight else {
                return
            }
            let targetY = scrollState.recomputeSingleOffset(
                contextHeight: Double(newHeight), spacing: Double(stackSpacing))
            pendingRestore = .toSingle(y: targetY, needsContextHeight: false)
            scheduleScrollRestore()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let centerLabel, !centerLabel.isEmpty {
                ToolbarItem(placement: .principal) {
                    Text(centerLabel)
                        .font(.metaStrong)
                        .monospacedDigit()
                        .foregroundStyle(Palette.muted)
                        .contentTransition(.numericText())
                        .accessibleLineLimit()
                }
            }
            if let trailingLabel, !trailingLabel.isEmpty {
                ToolbarItem(placement: .topBarTrailing) {
                    Text(trailingLabel)
                        .font(.metaStrong)
                        .foregroundStyle(Palette.fg.opacity(Metrics.Opacity.notSent))
                        .accessibleLineLimit()
                }
                .sharedBackgroundVisibility(.hidden)
            }
            if hasTrailing {
                ToolbarItem(placement: .topBarTrailing) {
                    trailing()
                }
            }
        }
    }

    private func restoreScrollAfterRotation(wasSplit: Bool, nowSplit: Bool) {
        let spacing = Double(stackSpacing)
        let measuredContext = Double(contextHeight)
        if !wasSplit, nowSplit {
            let target = scrollState.enterSplit(contextHeight: measuredContext, spacing: spacing)
            pendingRestore = .toSplit(context: target.context, actions: target.actions)
            // Immediately clear any portrait offset on the now-disabled outer scroll view.
            singlePosition.scrollTo(y: 0)
            scheduleScrollRestore()
        } else if wasSplit, !nowSplit {
            let targetY = scrollState.leaveSplit(contextHeight: measuredContext, spacing: spacing)
            pendingRestore = .toSingle(y: targetY, needsContextHeight: contextHeight <= 0)
            // Immediately clear any split-pane offsets on the now-disabled inner scroll views.
            contextPosition.scrollTo(y: 0)
            actionsPosition.scrollTo(y: 0)
            scheduleScrollRestore()
        } else {
            scrollRestoreTask?.cancel()
            pendingRestore = nil
        }
    }

    private func reapplyPendingRestoreIfReady(metrics: ScrollMetrics) {
        guard metrics.contentHeight > 0, metrics.containerHeight > 0 else { return }
        if case .toSingle(let y, _) = pendingRestore, y > 1, metrics.contentHeight <= metrics.containerHeight + 1 {
            // Wait until portrait layout expands the outer scroll view past its split-mode viewport height.
            return
        }
        applyPendingRestore()
        scheduleScrollRestore()
    }

    private func applyPendingRestore() {
        switch pendingRestore {
        case .toSplit(let context, let actions):
            singlePosition.scrollTo(y: 0)
            contextPosition.scrollTo(y: context)
            actionsPosition.scrollTo(y: actions)
        case .toSingle(let y, _):
            contextPosition.scrollTo(y: 0)
            actionsPosition.scrollTo(y: 0)
            singlePosition.scrollTo(y: y)
        case nil:
            break
        }
    }

    private func scheduleScrollRestore() {
        scrollRestoreTask?.cancel()
        scrollRestoreTask = Task { @MainActor in
            // Wait two main-actor turns so UIScrollView finishes updating its post-rotation contentSize before settling.
            await Task.yield()
            guard !Task.isCancelled else { return }
            applyPendingRestore()
            await Task.yield()
            guard !Task.isCancelled else { return }
            applyPendingRestore()
            if case .toSplit = pendingRestore {
                scrollState.settleSplitScroll(
                    context: Double(liveContextOffset), actions: Double(liveActionsOffset))
            }
            pendingRestore = nil
        }
    }

    private var activeDraftGeometry: PageDraftReveal.Geometry? {
        guard revealsWaitingDraft else { return nil }
        let metrics = isSplit ? actionsMetrics : singleMetrics
        let frame = isSplit ? actionsDraftFrame : singleDraftFrame
        guard let metrics, let frame else { return nil }
        return PageDraftReveal.Geometry(
            offsetY: Double(metrics.offsetY),
            contentHeight: Double(metrics.contentHeight),
            containerHeight: Double(metrics.visibleHeight),
            draftMinY: Double(frame.minY),
            draftMaxY: Double(frame.maxY)
        )
    }

    private var showsJumpPill: Bool {
        PageDraftReveal.showsDraftPill(
            hasWaitingDraft: revealsWaitingDraft && activeDraftGeometry != nil,
            isRestoringRotation: pendingRestore != nil,
            isAnimatingReveal: draftReveal.isAnimatingReveal,
            geometry: activeDraftGeometry,
            topMargin: Double(Metrics.Spacing.m),
            bottomMargin: Double(Metrics.Spacing.m)
        )
    }

    private var draftPill: some View {
        GlassEffectContainer {
            if showsJumpPill {
                draftPillContent {
                    jumpToWaitingDraft()
                }
                .padding(.bottom, Metrics.Spacing.m)
                .appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
        }
        .motion(Motion.toast, value: showsJumpPill)
    }

    private func handleScrollPhase(_ phase: ScrollPhase, forSplitActions: Bool) {
        guard revealsWaitingDraft, forSplitActions == isSplit else { return }
        let isHis = Self.isUserScroll(phase)
        isUserScrolling = isHis
        if isHis {
            draftReveal.noteUserScroll()
        } else if phase != .idle, !draftReveal.isAnimatingReveal, UIAccessibility.isVoiceOverRunning {
            draftReveal.noteUserScroll()
        } else if phase == .idle {
            draftReveal.noteScrollIdle()
        }
    }

    private static func isUserScroll(_ phase: ScrollPhase) -> Bool {
        switch phase {
        case .tracking, .interacting, .decelerating: true
        case .idle, .animating: false
        }
    }

    private func revealDraftIfNeeded() {
        guard revealsWaitingDraft, !isLoading else { return }
        guard
            let target = draftReveal.revealTarget(
                hasWaitingDraft: activeDraftGeometry != nil,
                isTopLayer: isTopLayer,
                isRestoringRotation: pendingRestore != nil,
                isUserScrolling: isUserScrolling,
                geometry: activeDraftGeometry,
                topMargin: Double(Metrics.Spacing.m),
                bottomMargin: Double(Metrics.Spacing.m)
            )
        else { return }
        scrollToDraft(target)
    }

    private func jumpToWaitingDraft() {
        guard let geometry = activeDraftGeometry,
            let target = PageDraftReveal.targetOffset(
                for: geometry,
                topMargin: Double(Metrics.Spacing.m),
                bottomMargin: Double(Metrics.Spacing.m))
        else { return }
        draftReveal.notePillJump(targetY: target)
        scrollToDraft(target)
    }

    private func scrollToDraft(_ target: Double) {
        Motion.animate(
            Motion.standard,
            {
                if isSplit {
                    actionsPosition.scrollTo(y: CGFloat(target))
                } else {
                    singlePosition.scrollTo(y: CGFloat(target))
                }
            },
            completion: {
                draftReveal.noteScrollIdle()
            }
        )
    }

}

/// Independent scroll pane node inside `PageShell` so its modifier chain stays a shallow `AttributeGraph` subtree
/// instead of being inlined twice into `PageShell.Body`.
private struct PagePaneScroll: View {
    let isSplit: Bool
    let hasTrailingSideBar: Bool
    @Binding var position: ScrollPosition
    let editedFoot: Binding<CGFloat?>?
    let waitingDraftFrame: Binding<CGRect?>?
    let followsKeyboard: Bool
    @Binding var measuredHeight: CGFloat
    let onMetrics: (PageShell.ScrollMetrics) -> Void
    var onScrollPhase: ((ScrollPhase) -> Void)?
    let content: () -> AnyView

    var body: some View {
        let splitTopPadding = hasTrailingSideBar ? Metrics.Spacing.l : Metrics.Spacing.s
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                content()
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, isSplit ? splitTopPadding : Metrics.Spacing.zero)
            .padding(.bottom, isSplit ? Metrics.Spacing.l : Metrics.Spacing.zero)
            .optionalEditedDraftFoot(editedFoot)
            .optionalWaitingDraftFrame(waitingDraftFrame)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: { height in
                if !isSplit, height > 0 { measuredHeight = height }
            }
        }
        // In single-column mode the inner scroll is disabled and sized to its content's natural height so the outer
        // ScrollView drives one unified vertical scroll without changing SwiftUI view identity on rotation.
        .frame(height: isSplit ? nil : (measuredHeight > 0 ? measuredHeight : nil))
        .scrollDisabled(!isSplit)
        .scrollBounceBehavior(isSplit ? .always : .basedOnSize, axes: .vertical)
        .scrollContentBackground(.hidden)
        .scrollEdgeEffectStyle(.soft, for: .vertical)
        .scrollDismissesKeyboard(.immediately)
        .scrollPosition($position)
        .scrollsToBottomWithKeyboard($position, isEnabled: followsKeyboard, editedFoot: editedFoot?.wrappedValue)
        .onScrollPhaseChange { _, phase in
            onScrollPhase?(phase)
        }
        .onScrollGeometryChange(for: PageShell.ScrollMetrics.self) {
            PageShell.ScrollMetrics(
                offsetY: max(0, $0.contentOffset.y + $0.contentInsets.top),
                contentHeight: $0.contentSize.height,
                containerHeight: $0.containerSize.height,
                visibleHeight: $0.containerSize.height - $0.contentInsets.top - $0.contentInsets.bottom
            )
        } action: { _, metrics in
            onMetrics(metrics)
        }
    }
}

extension View {
    @ViewBuilder fileprivate func optionalEditedDraftFoot(_ foot: Binding<CGFloat?>?) -> some View {
        if let foot { readsEditedDraftFoot(foot) } else { self }
    }

    @ViewBuilder fileprivate func optionalWaitingDraftFrame(_ frame: Binding<CGRect?>?) -> some View {
        if let frame { readsWaitingDraftFrame(frame) } else { self }
    }
}

/// Single-tree layout that stacks context and actions across the full available width in portrait/folded layouts and
/// places them side by side in Duo open landscape without rebuilding child view identity (SHARED-RULES §9).
private struct PagePanesLayout: Layout {
    let isSplit: Bool
    let columnSpacing: CGFloat
    let stackSpacing: CGFloat
    let fallbackWidth: CGFloat
    let splitHeight: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = CGFloat(
            DuoCardLayout.singleColumnWidth(availableWidth: Double(proposal.width ?? fallbackWidth)))
        if isSplit, subviews.count >= 2 {
            let height = max(0, proposal.height ?? splitHeight)
            return CGSize(width: width, height: height)
        }
        var totalHeight: CGFloat = 0
        for (index, subview) in subviews.enumerated() {
            if index > 0 { totalHeight += stackSpacing }
            totalHeight += subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
        }
        return CGSize(width: width, height: totalHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        if isSplit, subviews.count >= 2 {
            let paneWidth = max(0, (bounds.width - columnSpacing) / 2)
            let paneProposal = ProposedViewSize(width: paneWidth, height: bounds.height)
            subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.minY), anchor: .topLeading, proposal: paneProposal)
            subviews[1].place(
                at: CGPoint(x: bounds.minX + paneWidth + columnSpacing, y: bounds.minY), anchor: .topLeading,
                proposal: paneProposal)
            return
        }
        let columnWidth = CGFloat(DuoCardLayout.singleColumnWidth(availableWidth: Double(bounds.width)))
        var cursorY = bounds.minY
        for subview in subviews {
            let measured = subview.sizeThatFits(ProposedViewSize(width: columnWidth, height: nil))
            subview.place(
                at: CGPoint(x: bounds.minX, y: cursorY), anchor: .topLeading,
                proposal: ProposedViewSize(width: columnWidth, height: measured.height))
            cursorY += measured.height + stackSpacing
        }
    }
}

extension EnvironmentValues {
    /// Whether this layer (the thread, or one pushed page) is the one on top: the thread and every page stay mounted
    /// together, so a screen-wide event acts only on the top one.
    @Entry var isTopLayer = true
    /// The id of the pushed page this view is drawn in (`OutsideThreadDoor.Shown`): its files live as long as it does
    /// (`PageTempFiles`). Nil in the thread.
    @Entry var pageID: UUID?
    /// Whether this view is drawn in the thread itself, not in a page pushed over it.
    @Entry var isInThread = false
    /// The thread's namespace for the system zoom: a page grows from the row tapped to open it.
    @Entry var pageZoom: Namespace.ID?
}

extension View {
    /// What a page grows from when it opens and shrinks back into (`OutsideThreadDoor.open`'s `zoomFrom`, the same
    /// id); the system draws both. The id is the view's own (`zoomID`), so a ref shown on two layers never clashes.
    @ViewBuilder func pageZoomSource(_ id: String?) -> some View {
        if let id { modifier(PageZoomSource(id: id)) } else { self }
    }
}

/// A zoom source's id: the view's own scope (a `@State` UUID) and what it opens.
func zoomID(_ scope: UUID, _ what: String = "") -> String {
    "\(scope)/\(what)"
}

private struct PageZoomSource: ViewModifier {
    let id: String
    @Environment(\.pageZoom) private var namespace

    func body(content: Content) -> some View {
        if let namespace { content.matchedTransitionSource(id: id, in: namespace) } else { content }
    }
}

extension View {
    /// When the keyboard opens while he reads the end, the top layer's end (the newest lines, a page's buttons) rides
    /// up with it; scrolled back to earlier lines, nothing moves. Off by `isEnabled`, never by leaving it out: the page's
    /// content keeps its identity as the Duo turns. While he edits a draft (`editedFoot`, where it ends), it is the draft
    /// that stays above the keyboard and the field, wherever on the page it stands.
    func scrollsToBottomWithKeyboard(
        _ position: Binding<ScrollPosition>, isEnabled: Bool = true, editedFoot: CGFloat? = nil
    ) -> some View {
        modifier(ScrollsToBottomWithKeyboard(position: position, isEnabled: isEnabled, editedFoot: editedFoot))
    }

    /// What he is writing in (the draft open in the field, a password form): its page keeps its foot in view.
    func isEditedDraft(_ isEdited: Bool) -> some View {
        anchorPreference(key: EditedDraftBounds.self, value: .bounds) { isEdited ? $0 : nil }
    }

    /// Where the edited draft ends, counted from this view's top.
    fileprivate func readsEditedDraftFoot(_ foot: Binding<CGFloat?>) -> some View {
        backgroundPreferenceValue(EditedDraftBounds.self) { bounds in
            GeometryReader { proxy in
                Color.clear.onChange(of: bounds.map { proxy[$0].maxY }, initial: true) { _, new in
                    foot.wrappedValue = new
                }
            }
        }
    }
    /// Marks the waiting outgoing draft on a request page so `PageShell` can reveal it on arrival and offer
    /// its jump pill when scrolled away.
    func isWaitingDraftTarget(_ isTarget: Bool) -> some View {
        backgroundPreferenceValue(DraftContextEnd.self) { end in
            Color.clear.anchorPreference(key: WaitingDraftBounds.self, value: .bounds) {
                isTarget ? WaitingDraftBounds(card: $0, contextEnd: end) : nil
            }
        }
    }

    /// Where the waiting outgoing draft stands, in this scroll content's coordinate space.
    fileprivate func readsWaitingDraftFrame(_ frame: Binding<CGRect?>) -> some View {
        backgroundPreferenceValue(WaitingDraftBounds.self) { bounds in
            GeometryReader { proxy in
                Color.clear.onChange(of: bounds.map { $0.rect(in: proxy) }, initial: true) { _, new in
                    frame.wrappedValue = new
                }
            }
        }
    }
}

private struct EditedDraftBounds: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

private struct WaitingDraftBounds: PreferenceKey {
    let card: Anchor<CGRect>
    let contextEnd: Anchor<CGPoint>?

    func rect(in proxy: GeometryProxy) -> CGRect {
        let bounds = proxy[card]
        guard let contextEnd else { return bounds }
        let top = max(bounds.minY, proxy[contextEnd].y)
        return CGRect(x: bounds.minX, y: top, width: bounds.width, height: max(0, bounds.maxY - top))
    }

    static var defaultValue: Self? { nil }
    static func reduce(value: inout Self?, nextValue: () -> Self?) { value = value ?? nextValue() }
}

/// The scroll's bottom edge: its visible height, where it stands, the offset that shows the end, and whether he reads it.
private struct ScrollBottom: Equatable {
    var height: CGFloat = 0
    var offset: CGFloat = 0
    var end: CGFloat = 0
    var isNear = true

    /// The offset that shows the draft he edits: here if it is in view already, else just far enough.
    func showing(foot: CGFloat?) -> CGFloat {
        guard let foot else { return end }
        return min(end, max(offset, foot + Metrics.Spacing.s - height))
    }
}

private struct ScrollsToBottomWithKeyboard: ViewModifier {
    @Binding var position: ScrollPosition
    let isEnabled: Bool
    let editedFoot: CGFloat?
    @Environment(\.isTopLayer) private var isTopLayer
    @State private var bottom = ScrollBottom()
    /// Whether he was reading the end before the keyboard came.
    @State private var isNear = true
    /// While the keyboard opens over the end he was reading: the end rides up with it.
    @State private var isFollowing = false
    /// The end the ride is headed to, once it has started.
    @State private var ride: CGFloat?

    func body(content: Content) -> some View {
        content
            .onScrollGeometryChange(for: ScrollBottom.self) { geometry in
                // `scrollTo(y:)` counts from the content's top; `contentOffset` from above the top inset.
                let end = max(0, geometry.contentSize.height - geometry.containerSize.height)
                let offset = geometry.contentOffset.y + geometry.contentInsets.top
                return ScrollBottom(
                    height: geometry.containerSize.height, offset: offset, end: end,
                    isNear: offset >= end - geometry.containerSize.height / 4)
            } action: { old, new in
                bottom = new
                // The keyboard's part of the inset lands in one step the system animates: one ride on its curve. The
                // composer's part comes frame by frame; retargeting each frame would stall it, so it joins at the end.
                if isFollowing {
                    let target = new.showing(foot: editedFoot)
                    if ride == nil { Motion.animate(Motion.keyboard) { position.scrollTo(y: target) } }
                    ride = target
                } else if editedFoot != nil, new.height < old.height {
                    keepEditedInView()
                } else if new.height >= old.height {
                    // Not as the height shrinks: the keyboard shrinks it a frame before its notice and the inset come.
                    isNear = new.isNear
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
                isFollowing = isEnabled && isTopLayer && (isNear || editedFoot != nil)
            }
            // His words wrap onto one more line: the draft grows, and its foot stays.
            .onChange(of: editedFoot) { old, _ in if old != nil, !isFollowing { keepEditedInView() } }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if let ride { Motion.animate(Motion.standard) { position.scrollTo(y: ride) } }
                (isFollowing, ride) = (false, nil)
            }
            // Gone before it finished showing: no ride left to finish.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
                (isFollowing, ride) = (false, nil)
            }
    }

    /// The field grew or the draft did, frame by frame: the page keeps up at once, never with a ride of its own.
    private func keepEditedInView() {
        guard isEnabled, isTopLayer, editedFoot != nil else { return }
        let target = bottom.showing(foot: editedFoot)
        if target > bottom.offset { position.scrollTo(y: target) }
    }
}
