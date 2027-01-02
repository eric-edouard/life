import LifeNavigation
import LifeSettingsMeta
import Testing

/// SHARED-RULES §9: iPhone Duo split detection and reading-anchor preservation across portrait ↔ landscape rotation.
@Test func duoCardLayoutSplitThresholdsMatchFoldedAndOpenSizes() {
    let minWidth = 700.0
    let minHeight = 550.0
    // iPhone 18 Pro portrait & landscape: single column.
    #expect(!DuoCardLayout.isSplit(width: 402, height: 874, minWidth: minWidth, minHeight: minHeight))
    #expect(!DuoCardLayout.isSplit(width: 874, height: 402, minWidth: minWidth, minHeight: minHeight))
    // iPhone Duo folded portrait & landscape: single column.
    #expect(!DuoCardLayout.isSplit(width: 393, height: 852, minWidth: minWidth, minHeight: minHeight))
    #expect(!DuoCardLayout.isSplit(width: 852, height: 393, minWidth: minWidth, minHeight: minHeight))
    // iPhone Duo open portrait: single column (width <= height).
    #expect(!DuoCardLayout.isSplit(width: 786, height: 852, minWidth: minWidth, minHeight: minHeight))
    // iPhone Duo open landscape: two-pane split.
    #expect(DuoCardLayout.isSplit(width: 852, height: 786, minWidth: minWidth, minHeight: minHeight))
}

/// Regression case N3: single-column layouts fill the available width inside safe-area and gutter margins on both
/// compact phones and unfolded iPhone Duo portrait (never capped at 560 pt).
@Test func duoSingleColumnUsesFullAvailableWidthWithoutPortraitCap() {
    // Compact phone portrait (393 pt - 2 * 16 pt margins): fills available width.
    #expect(DuoCardLayout.singleColumnWidth(availableWidth: 361) == 361)
    // Unfolded iPhone Duo portrait (786 pt - 2 * 16 pt margins): uses full 754 pt instead of capping at 560 pt.
    #expect(DuoCardLayout.singleColumnWidth(availableWidth: 754) == 754)
    // Folded landscape with rail margin: fills available width.
    #expect(DuoCardLayout.singleColumnWidth(availableWidth: 812) == 812)
    // Negative or zero widths clamp cleanly to zero.
    #expect(DuoCardLayout.singleColumnWidth(availableWidth: 0) == 0)
    #expect(DuoCardLayout.singleColumnWidth(availableWidth: -24) == 0)
}

@Test func duoScrollAnchorPreservesReadingPositionAcrossRotation() {
    let contextHeight = 420.0
    let spacing = 20.0

    // Reading mid-context in portrait -> lands at the same offset in the left pane, actions at top.
    let midContext = DuoCardLayout.splitOffsets(
        fromSingleOffset: 180, contextHeight: contextHeight, spacing: spacing)
    #expect(midContext == DuoCardLayout.SplitOffsets(context: 180, actions: 0))
    #expect(
        DuoCardLayout.singleOffset(
            contextOffset: midContext.context, actionsOffset: midContext.actions, lastPane: .context,
            contextHeight: contextHeight, spacing: spacing) == 180)

    // Scrolled into the actions area in portrait -> lands in the right pane at the corresponding offset.
    let inActions = DuoCardLayout.splitOffsets(
        fromSingleOffset: 540, contextHeight: contextHeight, spacing: spacing)
    #expect(inActions == DuoCardLayout.SplitOffsets(context: 420, actions: 100))
    #expect(
        DuoCardLayout.singleOffset(
            contextOffset: inActions.context, actionsOffset: inActions.actions, lastPane: .actions,
            contextHeight: contextHeight, spacing: spacing) == 540)

    // Negative bounce offsets clamp cleanly to zero.
    #expect(
        DuoCardLayout.splitOffsets(fromSingleOffset: -24, contextHeight: contextHeight, spacing: spacing)
            == DuoCardLayout.SplitOffsets(context: 0, actions: 0))
    #expect(
        DuoCardLayout.singleOffset(
            contextOffset: -12, actionsOffset: 0, lastPane: .context, contextHeight: contextHeight, spacing: spacing)
            == 0)
}

/// Portrait -> open landscape -> portrait round trip keeps the portrait reading position even when the split panes fit
/// without scrolling (clamping the split offset to 0), while intentional scrolling in split mode updates the portrait
/// return position.
@Test func duoScrollStatePreservesPortraitPositionAcrossSplitRoundTrip() {
    let contextHeight = 480.0
    let spacing = 24.0
    var state = DuoCardLayout.ScrollState()

    // 1) User scrolls portrait down to 210pt, rotates to split landscape where both panes fit (clamped to 0), then
    // rotates back to portrait without scrolling in split -> exact 210pt portrait position returns.
    state.recordSingleScroll(210)
    let split = state.enterSplit(contextHeight: contextHeight, spacing: spacing)
    #expect(split == DuoCardLayout.SplitOffsets(context: 210, actions: 0))
    state.settleSplitScroll(context: 0, actions: 0)
    let backToPortrait = state.leaveSplit(contextHeight: contextHeight, spacing: spacing)
    #expect(backToPortrait == 210)
    #expect(state.singleOffset == 210)

    // 2) User enters split again and intentionally scrolls the actions pane down 90pt -> rotating back to portrait
    // lands in the actions section at `contextHeight + spacing + 90`.
    _ = state.enterSplit(contextHeight: contextHeight, spacing: spacing)
    state.settleSplitScroll(context: 0, actions: 0)
    state.recordSplitScroll(pane: .actions, offset: 90)
    let afterSplitScroll = state.leaveSplit(contextHeight: contextHeight, spacing: spacing)
    #expect(afterSplitScroll == contextHeight + spacing + 90)

    // 3) Card opened directly in split landscape (contextHeight == 0 at leaveSplit): once portrait measures
    // contextHeight, `recomputeSingleOffset` resolves the true portrait position.
    var landscapeFirst = DuoCardLayout.ScrollState()
    landscapeFirst.recordSplitScroll(pane: .actions, offset: 75)
    #expect(landscapeFirst.leaveSplit(contextHeight: 0, spacing: spacing) == spacing + 75)
    #expect(
        landscapeFirst.recomputeSingleOffset(contextHeight: contextHeight, spacing: spacing)
            == contextHeight + spacing + 75)
}
