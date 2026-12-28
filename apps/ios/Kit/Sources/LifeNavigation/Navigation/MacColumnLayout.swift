import Foundation

/// Pure column-width and auto-collapse rules for the Mac desktop shell.
/// All column limits live here so the shell and tests share one source of truth.
public enum MacColumnLayout {
    public static let windowMinWidth: Double = 900
    public static let windowMinHeight: Double = 620

    public static let railWidth: Double = 72
    /// Narrowest expanded sidebar where "Messaging" + "99+" fits on one line.
    public static let sidebarMin: Double = 200
    public static let sidebarDefault: Double = 238
    public static let sidebarMax: Double = 320

    public static let listMin: Double = 260
    public static let listDefault: Double = 340
    public static let listMax: Double = 480

    public static let contentMin: Double = 480
    public static let lifeDetailMin: Double = 400
    public static let contextMin: Double = 300
    public static let contextMax: Double = 360

    /// Margin between auto-collapsing and auto-expanding so dragging the window across a threshold never flickers.
    public static let hysteresis: Double = 24

    /// Sidebar drag threshold: released below 150 snaps to rail; dragged out past 150 reopens at `sidebarMin`.
    public static let sidebarSnapThreshold: Double = 150

    /// Gap between a list column's right edge and the adjacent page's text.
    public static let listToPageGap: Double = 24

    /// VoiceOver adjustment step in points.
    public static let accessibilityStep: Double = 20

    /// Single sidebar auto-collapse threshold used on every tab so switching tabs never collapses the sidebar.
    /// Derived from the three-column minimum: sidebar (200) + list (260) + content (480) = 940.
    public static let sidebarExpandedThreshold: Double = sidebarMin + listMin + contentMin

    public enum ContentMode: Equatable, Sendable {
        /// One main pane: Life alone, Search without an open result, Settings or Pendant.
        case single
        /// Life thread beside a detail page (covers the thread when both cannot keep their minimums).
        case lifeSplit
        /// Resizable list column (Messaging or Search with an open result) beside a detail/chat pane.
        case listAndDetail(chosenListWidth: Double, wantsContext: Bool)
    }

    public struct CollapseState: Equatable, Sendable {
        public var contextAutoCollapsed: Bool
        public var sidebarAutoCollapsed: Bool
        public var lifePageCoversThread: Bool

        public init(
            contextAutoCollapsed: Bool = false,
            sidebarAutoCollapsed: Bool = false,
            lifePageCoversThread: Bool = false
        ) {
            self.contextAutoCollapsed = contextAutoCollapsed
            self.sidebarAutoCollapsed = sidebarAutoCollapsed
            self.lifePageCoversThread = lifePageCoversThread
        }
    }

    public struct Result: Equatable, Sendable {
        public let sidebarWidth: Double
        public let isSidebarCompact: Bool
        public let canExpandSidebar: Bool
        public let availableWidth: Double
        public let rootWidth: Double
        public let detailWidth: Double
        public let contextWidth: Double
        public let showsContext: Bool
        public let lifePageCoversThread: Bool
        public let collapseState: CollapseState
    }

    public struct SidebarDragResult: Equatable, Sendable {
        public let width: Double
        public let isCollapsed: Bool
    }

    public static func clampSidebar(_ width: Double) -> Double {
        min(sidebarMax, max(sidebarMin, width))
    }

    public static func clampList(_ width: Double) -> Double {
        min(listMax, max(listMin, width))
    }

    /// Minimum window width needed to show the person panel beside a chat.
    /// With expanded sidebar: 200 + 260 + 480 + 300 = 1240 (returns at 1264).
    public static func contextThreshold(sidebarCompact: Bool) -> Double {
        (sidebarCompact ? railWidth : sidebarMin) + listMin + contentMin + contextMin
    }

    /// Minimum window width needed for Life thread and a detail page side by side.
    public static func lifeSplitThreshold(sidebarCompact: Bool) -> Double {
        (sidebarCompact ? railWidth : sidebarMin) + contentMin + lifeDetailMin
    }

    /// Computes all visible column widths from window width, saved user choices, what is open, and prior collapse state.
    public static func resolve(
        windowWidth: Double,
        chosenSidebarWidth: Double,
        userCollapsedSidebar: Bool,
        forcesCompactForTypeSize: Bool = false,
        mode: ContentMode,
        previous: CollapseState = CollapseState()
    ) -> Result {
        let width = max(0, windowWidth)
        let targetSidebar = clampSidebar(chosenSidebarWidth)
        let canExpandSidebar = !forcesCompactForTypeSize && width >= sidebarExpandedThreshold

        let sidebarAutoCollapsed: Bool
        if forcesCompactForTypeSize {
            sidebarAutoCollapsed = true
        } else if userCollapsedSidebar {
            sidebarAutoCollapsed = false
        } else if previous.sidebarAutoCollapsed {
            sidebarAutoCollapsed = width < sidebarExpandedThreshold + hysteresis
        } else {
            sidebarAutoCollapsed = width < sidebarExpandedThreshold
        }

        let isSidebarCompact = forcesCompactForTypeSize || userCollapsedSidebar || sidebarAutoCollapsed
        let minSidebar = isSidebarCompact ? railWidth : sidebarMin

        switch mode {
        case .single:
            let availableSlack = max(0, width - (minSidebar + contentMin))
            let sidebarWidth = isSidebarCompact ? railWidth : min(targetSidebar, sidebarMin + availableSlack)
            let available = max(0, width - sidebarWidth)
            return Result(
                sidebarWidth: sidebarWidth,
                isSidebarCompact: isSidebarCompact,
                canExpandSidebar: canExpandSidebar,
                availableWidth: available,
                rootWidth: available,
                detailWidth: 0,
                contextWidth: 0,
                showsContext: false,
                lifePageCoversThread: false,
                collapseState: CollapseState(
                    contextAutoCollapsed: false,
                    sidebarAutoCollapsed: sidebarAutoCollapsed,
                    lifePageCoversThread: false))

        case .lifeSplit:
            let splitThreshold = lifeSplitThreshold(sidebarCompact: isSidebarCompact)
            let lifePageCoversThread: Bool
            if previous.lifePageCoversThread {
                lifePageCoversThread = width < splitThreshold + hysteresis
            } else {
                lifePageCoversThread = width < splitThreshold
            }

            if lifePageCoversThread {
                let availableSlack = max(0, width - (minSidebar + contentMin))
                let sidebarWidth = isSidebarCompact ? railWidth : min(targetSidebar, sidebarMin + availableSlack)
                let available = max(0, width - sidebarWidth)
                return Result(
                    sidebarWidth: sidebarWidth,
                    isSidebarCompact: isSidebarCompact,
                    canExpandSidebar: canExpandSidebar,
                    availableWidth: available,
                    rootWidth: available,
                    detailWidth: available,
                    contextWidth: 0,
                    showsContext: false,
                    lifePageCoversThread: true,
                    collapseState: CollapseState(
                        contextAutoCollapsed: false,
                        sidebarAutoCollapsed: sidebarAutoCollapsed,
                        lifePageCoversThread: true))
            }

            let availableSlack = max(0, width - splitThreshold)
            let sidebarWidth = isSidebarCompact ? railWidth : min(targetSidebar, sidebarMin + availableSlack)
            let available = max(0, width - sidebarWidth)
            let rootWidth = lifeSplitRootWidth(available: available)
            let detailWidth = max(0, available - rootWidth)
            return Result(
                sidebarWidth: sidebarWidth,
                isSidebarCompact: isSidebarCompact,
                canExpandSidebar: canExpandSidebar,
                availableWidth: available,
                rootWidth: rootWidth,
                detailWidth: detailWidth,
                contextWidth: 0,
                showsContext: false,
                lifePageCoversThread: false,
                collapseState: CollapseState(
                    contextAutoCollapsed: false,
                    sidebarAutoCollapsed: sidebarAutoCollapsed,
                    lifePageCoversThread: false))

        case .listAndDetail(let chosenListWidth, let wantsContext):
            let targetList = clampList(chosenListWidth)
            let contextAutoCollapsed: Bool
            if !wantsContext {
                contextAutoCollapsed = false
            } else {
                let threshold = contextThreshold(sidebarCompact: isSidebarCompact)
                if previous.contextAutoCollapsed {
                    contextAutoCollapsed = width < threshold + hysteresis
                } else {
                    contextAutoCollapsed = width < threshold
                }
            }
            let showsContext = wantsContext && !contextAutoCollapsed

            let minContext = showsContext ? contextMin : 0
            let minTotal = minSidebar + listMin + contentMin + minContext
            let availableSlack = max(0, width - minTotal)

            let sidebarSlack = isSidebarCompact ? 0 : max(0, targetSidebar - sidebarMin)
            let listSlack = max(0, targetList - listMin)
            let contextSlack = showsContext ? max(0, contextMax - contextMin) : 0
            let totalDesiredSlack = sidebarSlack + listSlack + contextSlack

            let sidebarWidth: Double
            let listWidth: Double
            let contextWidth: Double

            if availableSlack >= totalDesiredSlack {
                sidebarWidth = isSidebarCompact ? railWidth : targetSidebar
                listWidth = targetList
                contextWidth = showsContext ? contextMax : 0
            } else if totalDesiredSlack > 0 {
                let ratio = availableSlack / totalDesiredSlack
                sidebarWidth = isSidebarCompact ? railWidth : (sidebarMin + sidebarSlack * ratio).rounded(.down)
                listWidth = (listMin + listSlack * ratio).rounded(.down)
                contextWidth = showsContext ? (contextMin + contextSlack * ratio).rounded(.down) : 0
            } else {
                sidebarWidth = minSidebar
                listWidth = min(listMin, max(0, width - minSidebar - contentMin - minContext))
                contextWidth = minContext
            }

            let available = max(0, width - sidebarWidth)
            let detailWidth = max(0, available - listWidth)
            return Result(
                sidebarWidth: sidebarWidth,
                isSidebarCompact: isSidebarCompact,
                canExpandSidebar: canExpandSidebar,
                availableWidth: available,
                rootWidth: listWidth,
                detailWidth: detailWidth,
                contextWidth: contextWidth,
                showsContext: showsContext,
                lifePageCoversThread: false,
                collapseState: CollapseState(
                    contextAutoCollapsed: contextAutoCollapsed,
                    sidebarAutoCollapsed: sidebarAutoCollapsed,
                    lifePageCoversThread: false))
        }
    }

    /// Width of a mounted tab's root pane when it is not the active tab, keeping inactive tabs from squeezing.
    public static func inactiveRootWidth(
        mode: ContentMode,
        availableWidth: Double
    ) -> Double {
        let available = max(0, availableWidth)
        switch mode {
        case .single:
            return available
        case .lifeSplit:
            if available < contentMin + lifeDetailMin {
                return available
            }
            return lifeSplitRootWidth(available: available)
        case .listAndDetail(let chosenListWidth, _):
            let maxList = max(listMin, available - contentMin)
            return min(clampList(chosenListWidth), maxList)
        }
    }

    /// Resolves a live or finished drag of the sidebar edge.
    /// Released below 150 snaps to rail; dragged out past 150 reopens at `sidebarMin` (200).
    public static func sidebarDrag(
        rawWidth: Double,
        startedCollapsed: Bool,
        isEnded: Bool,
        canExpand: Bool,
        maxFitWidth: Double
    ) -> SidebarDragResult {
        if !canExpand {
            return SidebarDragResult(width: sidebarMin, isCollapsed: true)
        }
        let upper = min(sidebarMax, max(sidebarMin, maxFitWidth))
        guard startedCollapsed else {
            if isEnded && rawWidth < sidebarSnapThreshold {
                return SidebarDragResult(width: sidebarMin, isCollapsed: true)
            }
            return SidebarDragResult(width: min(upper, max(sidebarMin, rawWidth)), isCollapsed: false)
        }
        if rawWidth > sidebarSnapThreshold {
            return SidebarDragResult(width: min(upper, max(sidebarMin, rawWidth)), isCollapsed: false)
        }
        return SidebarDragResult(width: sidebarMin, isCollapsed: true)
    }

    /// Maximum width the sidebar can take in the current window without pushing content below `contentMin`.
    public static func maxSidebarWidth(windowWidth: Double, mode: ContentMode) -> Double {
        let reserved: Double =
            switch mode {
            case .single:
                contentMin
            case .lifeSplit:
                contentMin
            case .listAndDetail:
                listMin + contentMin
            }
        return min(sidebarMax, max(sidebarMin, windowWidth - reserved))
    }

    /// Maximum width the list column (Messaging or Search) can take without pushing content below `contentMin`.
    public static func maxListWidth(availableWidth: Double) -> Double {
        min(listMax, max(listMin, availableWidth - contentMin))
    }

    private static func lifeSplitRootWidth(available: Double) -> Double {
        guard available > 0 else { return 0 }
        let ideal = (available * 0.52).rounded()
        let capped = min(ideal, available - lifeDetailMin)
        return min(available, max(contentMin, capped))
    }
}
