import LifeNavigation
import Testing

struct MacColumnLayoutTests {
    @Test func wideWindowHonorsChosenWidths() {
        let result = MacColumnLayout.resolve(
            windowWidth: 1700,
            chosenSidebarWidth: 280,
            userCollapsedSidebar: false,
            mode: .listAndDetail(chosenListWidth: 400, wantsContext: true))

        #expect(!result.isSidebarCompact)
        #expect(result.sidebarWidth == 280)
        #expect(result.rootWidth == 400)
        #expect(result.showsContext)
        #expect(result.contextWidth == MacColumnLayout.contextMax)
        let chatWidth = result.detailWidth - result.contextWidth
        #expect(chatWidth >= MacColumnLayout.contentMin)
    }

    @Test func narrowingShrinksColumnsBeforeClosingContextThenCollapsingSidebar() {
        let mode = MacColumnLayout.ContentMode.listAndDetail(chosenListWidth: 340, wantsContext: true)
        var state = MacColumnLayout.CollapseState()

        // At 1300: columns shrink from chosen toward min, person panel stays open (>= 300), chat >= 480.
        let at1300 = MacColumnLayout.resolve(
            windowWidth: 1300, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1300.collapseState
        #expect(!at1300.isSidebarCompact)
        #expect(at1300.showsContext)
        #expect(at1300.sidebarWidth >= MacColumnLayout.sidebarMin)
        #expect(at1300.rootWidth >= MacColumnLayout.listMin)
        #expect(at1300.contextWidth >= MacColumnLayout.contextMin)
        #expect(at1300.detailWidth - at1300.contextWidth >= MacColumnLayout.contentMin)

        // At 1239: below 1240, person panel closes; sidebar stays expanded.
        let at1239 = MacColumnLayout.resolve(
            windowWidth: 1239, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1239.collapseState
        #expect(!at1239.showsContext)
        #expect(state.contextAutoCollapsed)
        #expect(!at1239.isSidebarCompact)
        #expect(at1239.sidebarWidth == 238)
        #expect(at1239.rootWidth == 340)
        #expect(at1239.detailWidth >= MacColumnLayout.contentMin)

        // At 1000: above 940, sidebar stays expanded, columns shrink toward min, chat >= 480.
        let at1000 = MacColumnLayout.resolve(
            windowWidth: 1000, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1000.collapseState
        #expect(!at1000.showsContext)
        #expect(!at1000.isSidebarCompact)
        #expect(at1000.sidebarWidth >= MacColumnLayout.sidebarMin)
        #expect(at1000.rootWidth >= MacColumnLayout.listMin)
        #expect(at1000.detailWidth >= MacColumnLayout.contentMin)

        // At 939 (and 900): below 940, sidebar auto-collapses to rail; list and chat fit comfortably.
        let at900 = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at900.collapseState
        #expect(at900.isSidebarCompact)
        #expect(at900.sidebarWidth == MacColumnLayout.railWidth)
        #expect(!at900.canExpandSidebar)
        #expect(!at900.showsContext)
        #expect(at900.detailWidth >= MacColumnLayout.contentMin)
    }

    @Test func wideningRestoresSidebarAt964AndContextAt1264WithHysteresis() {
        let mode = MacColumnLayout.ContentMode.listAndDetail(chosenListWidth: 340, wantsContext: true)

        #expect(MacColumnLayout.sidebarExpandedThreshold == 940)
        #expect(MacColumnLayout.contextThreshold(sidebarCompact: false) == 1240)

        // Start narrow (both auto-collapsed).
        var state = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode
        ).collapseState
        #expect(state.sidebarAutoCollapsed)
        #expect(state.contextAutoCollapsed)

        // At 963 (inside 940..964 band): stays collapsed (no flicker), though manual expand is allowed.
        let at963 = MacColumnLayout.resolve(
            windowWidth: 963, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at963.collapseState
        #expect(at963.isSidebarCompact)
        #expect(at963.canExpandSidebar)

        // At 964: sidebar restores, context still closed.
        let at964 = MacColumnLayout.resolve(
            windowWidth: 964, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at964.collapseState
        #expect(!at964.isSidebarCompact)
        #expect(!at964.showsContext)

        // At 1263 (inside 1240..1264 band): context stays closed (no flicker).
        let at1263 = MacColumnLayout.resolve(
            windowWidth: 1263, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1263.collapseState
        #expect(!at1263.showsContext)

        // At 1264: context returns.
        let at1264 = MacColumnLayout.resolve(
            windowWidth: 1264, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        #expect(at1264.showsContext)
        #expect(!at1264.isSidebarCompact)

        // At 1700: chosen widths fully restored.
        let at1700 = MacColumnLayout.resolve(
            windowWidth: 1700, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode,
            previous: at1264.collapseState)
        #expect(at1700.sidebarWidth == 280)
        #expect(at1700.rootWidth == 340)
        #expect(at1700.showsContext)
    }

    @Test func sidebarFollowsOneThresholdAcrossAllTabs() {
        let modes: [MacColumnLayout.ContentMode] = [
            .single,
            .lifeSplit,
            .listAndDetail(chosenListWidth: 340, wantsContext: false),
            .listAndDetail(chosenListWidth: 340, wantsContext: true),
        ]
        for mode in modes {
            let below = MacColumnLayout.resolve(
                windowWidth: 939, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
            #expect(below.isSidebarCompact)
            #expect(!below.canExpandSidebar)

            let at = MacColumnLayout.resolve(
                windowWidth: 940, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
            #expect(!at.isSidebarCompact)
            #expect(at.canExpandSidebar)
        }
    }

    @Test func userCollapsedSidebarIsNeverOverwrittenOnWidening() {
        let mode = MacColumnLayout.ContentMode.listAndDetail(chosenListWidth: 340, wantsContext: true)
        let narrow = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 260, userCollapsedSidebar: true, mode: mode)
        #expect(narrow.isSidebarCompact)
        #expect(!narrow.canExpandSidebar)

        let wide = MacColumnLayout.resolve(
            windowWidth: 1700, chosenSidebarWidth: 260, userCollapsedSidebar: true, mode: mode,
            previous: narrow.collapseState)
        #expect(wide.isSidebarCompact)
        #expect(wide.sidebarWidth == MacColumnLayout.railWidth)
        #expect(wide.canExpandSidebar)
        #expect(wide.showsContext)
    }

    @Test func contentNeverDropsBelowMinimumAcrossAllWidthsAndModes() {
        let modes: [MacColumnLayout.ContentMode] = [
            .single,
            .lifeSplit,
            .listAndDetail(chosenListWidth: MacColumnLayout.listMax, wantsContext: false),
            .listAndDetail(chosenListWidth: MacColumnLayout.listMax, wantsContext: true),
        ]
        for mode in modes {
            for width in stride(from: 900.0, through: 1700.0, by: 25.0) {
                let result = MacColumnLayout.resolve(
                    windowWidth: width,
                    chosenSidebarWidth: MacColumnLayout.sidebarMax,
                    userCollapsedSidebar: false,
                    mode: mode)
                switch mode {
                case .single:
                    #expect(result.rootWidth >= MacColumnLayout.contentMin)
                case .lifeSplit:
                    if result.lifePageCoversThread {
                        #expect(result.detailWidth >= MacColumnLayout.contentMin)
                    } else {
                        #expect(result.rootWidth >= MacColumnLayout.contentMin)
                        #expect(result.detailWidth >= MacColumnLayout.lifeDetailMin)
                    }
                case .listAndDetail:
                    let chatWidth = result.detailWidth - result.contextWidth
                    #expect(chatWidth >= MacColumnLayout.contentMin)
                }
            }
        }
    }

    @Test func lifePageCoversThreadWhenBothCannotKeepMinimumsWithHysteresis() {
        // 200 + 480 + 400 = 1080 minimum for side-by-side with expanded sidebar.
        let at1120 = MacColumnLayout.resolve(
            windowWidth: 1120, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit)
        #expect(!at1120.lifePageCoversThread)
        #expect(at1120.rootWidth >= MacColumnLayout.contentMin)
        #expect(at1120.detailWidth >= MacColumnLayout.lifeDetailMin)

        // At 1000: cannot fit both 480 + 400 beside expanded sidebar (200) -> covers thread.
        let at1000 = MacColumnLayout.resolve(
            windowWidth: 1000, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1120.collapseState)
        #expect(!at1000.isSidebarCompact)
        #expect(at1000.lifePageCoversThread)
        #expect(at1000.detailWidth == at1000.availableWidth)

        // Widening to 1103 (inside 1080..1104 band): still covering (no flicker).
        let at1103 = MacColumnLayout.resolve(
            windowWidth: 1103, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1000.collapseState)
        #expect(at1103.lifePageCoversThread)

        // At 1104: side-by-side returns.
        let at1104 = MacColumnLayout.resolve(
            windowWidth: 1104, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1103.collapseState)
        #expect(!at1104.lifePageCoversThread)
        #expect(at1104.rootWidth >= MacColumnLayout.contentMin)
        #expect(at1104.detailWidth >= MacColumnLayout.lifeDetailMin)
    }

    @Test func searchWithoutOpenResultUsesSingleCenteredColumn() {
        let result = MacColumnLayout.resolve(
            windowWidth: 1300, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .single)
        #expect(result.detailWidth == 0)
        #expect(result.rootWidth == result.availableWidth)
        #expect(!result.showsContext)
    }

    @Test func sidebarDragSnapsBelow150OnReleaseAndReopensPast150() {
        // While dragging below 150 from expanded, holds at sidebarMin (200) until release.
        let midDrag = MacColumnLayout.sidebarDrag(
            rawWidth: 140, startedCollapsed: false, isEnded: false, canExpand: true, maxFitWidth: 320)
        #expect(!midDrag.isCollapsed)
        #expect(midDrag.width == MacColumnLayout.sidebarMin)

        // Released below 150 snaps to rail.
        let releasedBelow = MacColumnLayout.sidebarDrag(
            rawWidth: 149, startedCollapsed: false, isEnded: true, canExpand: true, maxFitWidth: 320)
        #expect(releasedBelow.isCollapsed)

        // Released at 150 stays open at 200.
        let releasedAt = MacColumnLayout.sidebarDrag(
            rawWidth: 150, startedCollapsed: false, isEnded: true, canExpand: true, maxFitWidth: 320)
        #expect(!releasedAt.isCollapsed)
        #expect(releasedAt.width == MacColumnLayout.sidebarMin)

        // Dragging out from rail stays collapsed at 150, reopens at 200 past 150.
        let fromRailNotYet = MacColumnLayout.sidebarDrag(
            rawWidth: 150, startedCollapsed: true, isEnded: false, canExpand: true, maxFitWidth: 320)
        #expect(fromRailNotYet.isCollapsed)

        let fromRailOpen = MacColumnLayout.sidebarDrag(
            rawWidth: 151, startedCollapsed: true, isEnded: false, canExpand: true, maxFitWidth: 320)
        #expect(!fromRailOpen.isCollapsed)
        #expect(fromRailOpen.width == MacColumnLayout.sidebarMin)

        // Cannot drag open when window cannot fit expanded sidebar.
        let blocked = MacColumnLayout.sidebarDrag(
            rawWidth: 250, startedCollapsed: true, isEnded: false, canExpand: false, maxFitWidth: 320)
        #expect(blocked.isCollapsed)
    }
}
