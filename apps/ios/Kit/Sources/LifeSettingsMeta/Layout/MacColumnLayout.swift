import Foundation

/// Pure column-width and auto-collapse rules for the Mac desktop shell.
/// All column limits live here so the shell and tests share one source of truth.
public enum MacColumnLayout {
    public static let windowMinWidth: Double = 900
    public static let windowMinHeight: Double = 620

    public static let railWidth: Double = 72
    public static let sidebarMin: Double = 200
    public static let sidebarDefault: Double = 238
    public static let sidebarMax: Double = 320

    public static let listMin: Double = 260
    public static let listDefault: Double = 340
    public static let listMax: Double = 480

    public static let settingsColumnMin: Double = 200
    public static let settingsColumnDefault: Double = 216
    public static let settingsColumnMax: Double = 280
    public static let settingsMapTarget: Double = OverviewNodeSettings.mapTargetWidth
    /// Tabs fold to icons in Settings below 200 + 200 + 864 = 1264 (back at 1288).
    public static let settingsTabsExpandedThreshold: Double = sidebarMin + settingsColumnMin + settingsMapTarget
    /// Settings column floats over the pane below 1100 (back at 1124).
    public static let settingsColumnDockedThreshold: Double = 1100

    public static let contentMin: Double = 480
    public static let lifeDetailMin: Double = 400
    public static let contextMin: Double = 300
    public static let contextMax: Double = 360

    /// Extra leading inset between a list edge and adjacent page content (8 pt + ChatPage's 16 pt = 24 pt).
    public static let listGap: Double = 8
    /// Margin between auto-collapsing and auto-expanding so dragging the window across a threshold never flickers.
    public static let hysteresis: Double = 24
    /// Sidebar drag threshold: released below 150 snaps to rail; dragged out past 150 reopens at `sidebarMin`.
    public static let sidebarSnapThreshold: Double = 150
    /// VoiceOver adjustment step in points.
    public static let accessibilityStep: Double = 20

    /// Right-of-sidebar room reserved on ordinary tabs so the sidebar keeps one width across tabs.
    public static let standardRightNeed: Double = listMin + listGap + contentMin
    /// Single sidebar auto-collapse threshold used on every tab: 200 + 260 + 8 + 480 = 948 (back at 972).
    public static let sidebarExpandedThreshold: Double = sidebarMin + standardRightNeed

    public enum ContentMode: Equatable, Sendable {
        /// One main pane: Life alone, Search without an open result, or Pendant.
        case single
        /// Life thread beside a detail page (covers the thread when both cannot keep their minimums).
        case lifeSplit
        /// Resizable list column (Messaging or Search with an open result) beside a detail/chat pane.
        case listAndDetail(chosenListWidth: Double, wantsContext: Bool)
        /// One Settings: tabs | settings column (or floating below 1100) | pane.
        case settings(chosenColumnWidth: Double)
    }

    public struct CollapseState: Equatable, Sendable {
        public var contextAutoCollapsed: Bool
        public var sidebarAutoCollapsed: Bool
        public var lifePageCoversThread: Bool
        public var settingsSidebarAutoCollapsed: Bool
        public var settingsColumnFloating: Bool

        public init(
            contextAutoCollapsed: Bool = false,
            sidebarAutoCollapsed: Bool = false,
            lifePageCoversThread: Bool = false,
            settingsSidebarAutoCollapsed: Bool = false,
            settingsColumnFloating: Bool = false
        ) {
            self.contextAutoCollapsed = contextAutoCollapsed
            self.sidebarAutoCollapsed = sidebarAutoCollapsed
            self.lifePageCoversThread = lifePageCoversThread
            self.settingsSidebarAutoCollapsed = settingsSidebarAutoCollapsed
            self.settingsColumnFloating = settingsColumnFloating
        }
    }

    public struct Result: Equatable, Sendable {
        public let sidebarWidth: Double
        public let sidebarMaxFit: Double
        public let isSidebarCompact: Bool
        public let canExpandSidebar: Bool
        public let availableWidth: Double
        public let rootWidth: Double
        public let listMaxFit: Double
        public let detailWidth: Double
        public let contextWidth: Double
        public let showsContext: Bool
        public let lifePageCoversThread: Bool
        public let settingsColumnWidth: Double
        public let settingsColumnMaxFit: Double
        public let isSettingsColumnFloating: Bool
        public let collapseState: CollapseState

        public var settingsPaneWidth: Double {
            max(0, availableWidth - settingsColumnWidth)
        }
    }

    public static func clampSidebar(_ width: Double) -> Double {
        guard width.isFinite else { return sidebarDefault }
        return min(sidebarMax, max(sidebarMin, width))
    }

    public static func clampList(_ width: Double) -> Double {
        guard width.isFinite else { return listDefault }
        return min(listMax, max(listMin, width))
    }

    public static func clampSettingsColumn(_ width: Double) -> Double {
        guard width.isFinite else { return settingsColumnDefault }
        return min(settingsColumnMax, max(settingsColumnMin, width))
    }

    public static func contextThreshold(sidebarCompact: Bool) -> Double {
        (sidebarCompact ? railWidth : sidebarMin) + standardRightNeed + contextMin
    }

    public static func lifeSplitThreshold(sidebarCompact: Bool) -> Double {
        (sidebarCompact ? railWidth : sidebarMin) + contentMin + lifeDetailMin
    }

    /// Computes all visible column widths in fixed priority order (sidebar -> list -> context panel -> content)
    /// so dragging any column tracks 1:1 up to its limit without moving sibling columns.
    public static func resolve(
        windowWidth: Double,
        chosenSidebarWidth: Double,
        userCollapsedSidebar: Bool,
        forcesCompactForTypeSize: Bool = false,
        mode: ContentMode,
        previous: CollapseState = CollapseState()
    ) -> Result {
        let width = windowWidth.isFinite ? max(0, windowWidth) : 0
        if case .settings(let chosenColumnWidth) = mode {
            let canExpandSidebar = !forcesCompactForTypeSize && width >= settingsTabsExpandedThreshold
            let settingsSidebarAutoCollapsed =
                forcesCompactForTypeSize
                || (!userCollapsedSidebar
                    && isClosed(
                        width, below: settingsTabsExpandedThreshold,
                        wasClosed: previous.settingsSidebarAutoCollapsed))
            let isSidebarCompact = forcesCompactForTypeSize || userCollapsedSidebar || settingsSidebarAutoCollapsed
            let settingsColumnFloating = isClosed(
                width, below: settingsColumnDockedThreshold, wasClosed: previous.settingsColumnFloating)
            let sidebarMaxFit = clampSidebar(width - settingsMapTarget - settingsColumnMin)
            let sidebarWidth = isSidebarCompact ? railWidth : min(clampSidebar(chosenSidebarWidth), sidebarMaxFit)
            let available = max(0, width - sidebarWidth)
            let settingsColumnMaxFit =
                settingsColumnFloating ? settingsColumnMin : clampSettingsColumn(available - settingsMapTarget)
            let settingsColumnWidth =
                settingsColumnFloating ? 0 : min(clampSettingsColumn(chosenColumnWidth), settingsColumnMaxFit)

            return Result(
                sidebarWidth: sidebarWidth,
                sidebarMaxFit: sidebarMaxFit,
                isSidebarCompact: isSidebarCompact,
                canExpandSidebar: canExpandSidebar,
                availableWidth: available,
                rootWidth: available,
                listMaxFit: listMin,
                detailWidth: 0,
                contextWidth: 0,
                showsContext: false,
                lifePageCoversThread: false,
                settingsColumnWidth: settingsColumnWidth,
                settingsColumnMaxFit: settingsColumnMaxFit,
                isSettingsColumnFloating: settingsColumnFloating,
                collapseState: CollapseState(
                    contextAutoCollapsed: previous.contextAutoCollapsed,
                    sidebarAutoCollapsed: previous.sidebarAutoCollapsed,
                    lifePageCoversThread: previous.lifePageCoversThread,
                    settingsSidebarAutoCollapsed: settingsSidebarAutoCollapsed,
                    settingsColumnFloating: settingsColumnFloating))
        }

        let canExpandSidebar = !forcesCompactForTypeSize && width >= sidebarExpandedThreshold
        let sidebarAutoCollapsed =
            forcesCompactForTypeSize
            || (!userCollapsedSidebar
                && isClosed(width, below: sidebarExpandedThreshold, wasClosed: previous.sidebarAutoCollapsed))
        let isSidebarCompact = forcesCompactForTypeSize || userCollapsedSidebar || sidebarAutoCollapsed

        let wantsContext: Bool =
            if case .listAndDetail(_, let wants) = mode { wants } else { false }
        let contextAutoCollapsed =
            wantsContext
            && isClosed(
                width, below: contextThreshold(sidebarCompact: isSidebarCompact),
                wasClosed: previous.contextAutoCollapsed)
        let showsContext = wantsContext && !contextAutoCollapsed

        let lifePageCoversThread =
            mode == .lifeSplit
            && isClosed(
                width, below: lifeSplitThreshold(sidebarCompact: isSidebarCompact),
                wasClosed: previous.lifePageCoversThread)

        let rightNeed: Double =
            if showsContext {
                standardRightNeed + contextMin
            } else if mode == .lifeSplit && !lifePageCoversThread {
                contentMin + lifeDetailMin
            } else {
                standardRightNeed
            }

        let sidebarMaxFit = clampSidebar(width - rightNeed)
        let sidebarWidth = isSidebarCompact ? railWidth : min(clampSidebar(chosenSidebarWidth), sidebarMaxFit)
        let available = max(0, width - sidebarWidth)

        let rootWidth = Self.rootWidth(
            for: mode, availableWidth: available, showsContext: showsContext, lifeCoversThread: lifePageCoversThread)
        let listMaxFit: Double
        let detailWidth: Double
        let contextWidth: Double

        switch mode {
        case .single, .settings:
            listMaxFit = listMin
            detailWidth = 0
            contextWidth = 0

        case .lifeSplit:
            listMaxFit = listMin
            contextWidth = 0
            detailWidth = lifePageCoversThread ? available : max(0, available - rootWidth)

        case .listAndDetail:
            listMaxFit = clampList(available - listGap - contentMin - (showsContext ? contextMin : 0))
            detailWidth = max(0, available - rootWidth)
            contextWidth =
                showsContext
                ? min(contextMax, max(contextMin, detailWidth - listGap - contentMin))
                : 0
        }

        return Result(
            sidebarWidth: sidebarWidth,
            sidebarMaxFit: sidebarMaxFit,
            isSidebarCompact: isSidebarCompact,
            canExpandSidebar: canExpandSidebar,
            availableWidth: available,
            rootWidth: rootWidth,
            listMaxFit: listMaxFit,
            detailWidth: detailWidth,
            contextWidth: contextWidth,
            showsContext: showsContext,
            lifePageCoversThread: lifePageCoversThread,
            settingsColumnWidth: 0,
            settingsColumnMaxFit: settingsColumnMin,
            isSettingsColumnFloating: false,
            collapseState: CollapseState(
                contextAutoCollapsed: contextAutoCollapsed,
                sidebarAutoCollapsed: sidebarAutoCollapsed,
                lifePageCoversThread: lifePageCoversThread,
                settingsSidebarAutoCollapsed: false,
                settingsColumnFloating: false))
    }

    /// Root pane width for a given content mode inside `availableWidth` (shared by active and hidden mounted tabs).
    public static func rootWidth(
        for mode: ContentMode,
        availableWidth: Double,
        showsContext: Bool = false,
        lifeCoversThread: Bool? = nil
    ) -> Double {
        let available = max(0, availableWidth)
        switch mode {
        case .single, .settings:
            return available
        case .lifeSplit:
            let covers = lifeCoversThread ?? (available < contentMin + lifeDetailMin)
            if covers { return available }
            let ideal = (available * 0.52).rounded()
            return min(available, max(contentMin, min(ideal, available - lifeDetailMin)))
        case .listAndDetail(let chosenListWidth, _):
            let maxFit = clampList(available - listGap - contentMin - (showsContext ? contextMin : 0))
            return min(clampList(chosenListWidth), maxFit)
        }
    }

    /// Resolves a live or finished drag of the sidebar edge. Returns `nil` for the icon rail.
    /// Released below 150 snaps to rail; dragged out past 150 reopens at `sidebarMin` (200).
    public static func sidebarDrag(
        rawWidth: Double,
        startedCollapsed: Bool,
        isEnded: Bool,
        maxFitWidth: Double
    ) -> Double? {
        let upper = min(sidebarMax, max(sidebarMin, maxFitWidth))
        if startedCollapsed {
            guard rawWidth > sidebarSnapThreshold else { return nil }
            return min(upper, max(sidebarMin, rawWidth))
        }
        if isEnded && rawWidth < sidebarSnapThreshold {
            return nil
        }
        return min(upper, max(sidebarMin, rawWidth))
    }

    private static func isClosed(_ width: Double, below limit: Double, wasClosed: Bool) -> Bool {
        width < limit + (wasClosed ? hysteresis : 0)
    }
}
