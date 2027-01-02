import LifeNavigation
import LifeSettingsMeta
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
        let chatWidth = result.detailWidth - MacColumnLayout.listGap - result.contextWidth
        #expect(chatWidth >= MacColumnLayout.contentMin)
    }

    @Test func draggedColumnFollowsPointer1To1UpToLimitAndSiblingsStayStill() {
        for (windowWidth, wantsContext) in [(1000.0, false), (1120.0, false), (1300.0, true), (1700.0, true)] {
            let base = MacColumnLayout.resolve(
                windowWidth: windowWidth, chosenSidebarWidth: 238, userCollapsedSidebar: false,
                mode: .listAndDetail(chosenListWidth: 340, wantsContext: wantsContext))

            // Dragging list to any pointer x shows min(max(260, x), listMaxFit) and never moves the sidebar.
            for pointer in stride(from: 260.0, through: 480.0, by: 20.0) {
                let dragged = MacColumnLayout.resolve(
                    windowWidth: windowWidth, chosenSidebarWidth: 238, userCollapsedSidebar: false,
                    mode: .listAndDetail(chosenListWidth: pointer, wantsContext: wantsContext))
                #expect(dragged.rootWidth == min(pointer, base.listMaxFit))
                #expect(dragged.sidebarWidth == base.sidebarWidth)
                let chatWidth = dragged.detailWidth - MacColumnLayout.listGap - dragged.contextWidth
                #expect(chatWidth >= MacColumnLayout.contentMin)
            }

            // Dragging sidebar to any pointer x shows min(max(200, x), sidebarMaxFit).
            for pointer in stride(from: 200.0, through: 320.0, by: 20.0) {
                let dragged = MacColumnLayout.resolve(
                    windowWidth: windowWidth, chosenSidebarWidth: pointer, userCollapsedSidebar: false,
                    mode: .listAndDetail(chosenListWidth: 340, wantsContext: wantsContext))
                #expect(dragged.sidebarWidth == min(pointer, base.sidebarMaxFit))
            }
        }
    }

    @Test func sidebarKeepsSameWidthAcrossTabsOutsidePanelAndLifeSplitBands() {
        for windowWidth in [1000.0, 1120.0, 1300.0, 1700.0] {
            let single = MacColumnLayout.resolve(
                windowWidth: windowWidth, chosenSidebarWidth: 320, userCollapsedSidebar: false, mode: .single)
            let messaging = MacColumnLayout.resolve(
                windowWidth: windowWidth, chosenSidebarWidth: 320, userCollapsedSidebar: false,
                mode: .listAndDetail(chosenListWidth: 340, wantsContext: false))
            let searchOpen = MacColumnLayout.resolve(
                windowWidth: windowWidth, chosenSidebarWidth: 320, userCollapsedSidebar: false,
                mode: .listAndDetail(chosenListWidth: 400, wantsContext: false))

            #expect(single.sidebarWidth == messaging.sidebarWidth)
            #expect(single.sidebarWidth == searchOpen.sidebarWidth)
        }

        // At 1300 with default 238 sidebar, opening a chat with person panel still keeps sidebar at 238.
        let searchAt1300 = MacColumnLayout.resolve(
            windowWidth: 1300, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .single)
        let chatAt1300 = MacColumnLayout.resolve(
            windowWidth: 1300, chosenSidebarWidth: 238, userCollapsedSidebar: false,
            mode: .listAndDetail(chosenListWidth: 340, wantsContext: true))
        #expect(searchAt1300.sidebarWidth == 238)
        #expect(chatAt1300.sidebarWidth == 238)
    }

    @Test func narrowingShrinksColumnsBeforeClosingContextThenCollapsingSidebar() {
        let mode = MacColumnLayout.ContentMode.listAndDetail(chosenListWidth: 340, wantsContext: true)
        let contextLimit = MacColumnLayout.contextThreshold(sidebarCompact: false)
        let sidebarLimit = MacColumnLayout.sidebarExpandedThreshold
        var state = MacColumnLayout.CollapseState()

        // At 1300: person panel stays open, chat >= 480 after listGap.
        let at1300 = MacColumnLayout.resolve(
            windowWidth: 1300, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1300.collapseState
        #expect(!at1300.isSidebarCompact)
        #expect(at1300.showsContext)
        #expect(at1300.detailWidth - MacColumnLayout.listGap - at1300.contextWidth >= MacColumnLayout.contentMin)

        // Below contextLimit: person panel closes; sidebar stays expanded.
        let belowContext = MacColumnLayout.resolve(
            windowWidth: contextLimit - 1, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode,
            previous: state)
        state = belowContext.collapseState
        #expect(!belowContext.showsContext)
        #expect(state.contextAutoCollapsed)
        #expect(!belowContext.isSidebarCompact)
        #expect(belowContext.detailWidth - MacColumnLayout.listGap >= MacColumnLayout.contentMin)

        // At 1000: above sidebarLimit, sidebar stays expanded, chat >= 480.
        let at1000 = MacColumnLayout.resolve(
            windowWidth: 1000, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        state = at1000.collapseState
        #expect(!at1000.showsContext)
        #expect(!at1000.isSidebarCompact)
        #expect(at1000.detailWidth - MacColumnLayout.listGap >= MacColumnLayout.contentMin)

        // Below sidebarLimit (900): sidebar auto-collapses to rail; list and chat fit comfortably.
        let at900 = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode, previous: state)
        #expect(at900.isSidebarCompact)
        #expect(at900.sidebarWidth == MacColumnLayout.railWidth)
        #expect(!at900.canExpandSidebar)
        #expect(!at900.showsContext)
        #expect(at900.detailWidth - MacColumnLayout.listGap >= MacColumnLayout.contentMin)
        #expect(sidebarLimit == 948)
        #expect(contextLimit == 1248)
    }

    @Test func wideningRestoresSidebarAndContextInReverseOrderWithHysteresis() {
        let mode = MacColumnLayout.ContentMode.listAndDetail(chosenListWidth: 340, wantsContext: true)
        let sidebarLimit = MacColumnLayout.sidebarExpandedThreshold
        let contextLimit = MacColumnLayout.contextThreshold(sidebarCompact: false)

        var state = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode
        ).collapseState
        #expect(state.sidebarAutoCollapsed)
        #expect(state.contextAutoCollapsed)

        let inSidebarBand = MacColumnLayout.resolve(
            windowWidth: sidebarLimit + MacColumnLayout.hysteresis - 1,
            chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = inSidebarBand.collapseState
        #expect(inSidebarBand.isSidebarCompact)
        #expect(inSidebarBand.canExpandSidebar)

        let sidebarBack = MacColumnLayout.resolve(
            windowWidth: sidebarLimit + MacColumnLayout.hysteresis,
            chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = sidebarBack.collapseState
        #expect(!sidebarBack.isSidebarCompact)
        #expect(!sidebarBack.showsContext)

        let inContextBand = MacColumnLayout.resolve(
            windowWidth: contextLimit + MacColumnLayout.hysteresis - 1,
            chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        state = inContextBand.collapseState
        #expect(!inContextBand.showsContext)

        let contextBack = MacColumnLayout.resolve(
            windowWidth: contextLimit + MacColumnLayout.hysteresis,
            chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode, previous: state)
        #expect(contextBack.showsContext)
        #expect(!contextBack.isSidebarCompact)

        let at1700 = MacColumnLayout.resolve(
            windowWidth: 1700, chosenSidebarWidth: 280, userCollapsedSidebar: false, mode: mode,
            previous: contextBack.collapseState)
        #expect(at1700.sidebarWidth == 280)
        #expect(at1700.rootWidth == 340)
        #expect(at1700.showsContext)
    }

    @Test func sidebarFollowsOneThresholdAcrossAllTabs() {
        let limit = MacColumnLayout.sidebarExpandedThreshold
        let modes: [MacColumnLayout.ContentMode] = [
            .single,
            .lifeSplit,
            .listAndDetail(chosenListWidth: 340, wantsContext: false),
            .listAndDetail(chosenListWidth: 340, wantsContext: true),
        ]
        for mode in modes {
            let below = MacColumnLayout.resolve(
                windowWidth: limit - 1, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
            #expect(below.isSidebarCompact)
            #expect(!below.canExpandSidebar)

            let at = MacColumnLayout.resolve(
                windowWidth: limit, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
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

    @Test func contentNeverDropsBelowMinimumAfterGapAcrossAllWidthsAndModes() {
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
                    let chatWidth = result.detailWidth - MacColumnLayout.listGap - result.contextWidth
                    #expect(chatWidth >= MacColumnLayout.contentMin)
                case .settings:
                    #expect(result.settingsPaneWidth >= MacColumnLayout.contentMin)
                }
            }
        }
    }

    @Test func lifePageCoversThreadWhenBothCannotKeepMinimumsWithHysteresis() {
        let at1120 = MacColumnLayout.resolve(
            windowWidth: 1120, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit)
        #expect(!at1120.lifePageCoversThread)
        #expect(at1120.rootWidth >= MacColumnLayout.contentMin)
        #expect(at1120.detailWidth >= MacColumnLayout.lifeDetailMin)

        let at1000 = MacColumnLayout.resolve(
            windowWidth: 1000, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1120.collapseState)
        #expect(!at1000.isSidebarCompact)
        #expect(at1000.lifePageCoversThread)
        #expect(at1000.detailWidth == at1000.availableWidth)

        let at1103 = MacColumnLayout.resolve(
            windowWidth: 1103, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1000.collapseState)
        #expect(at1103.lifePageCoversThread)

        let at1104 = MacColumnLayout.resolve(
            windowWidth: 1104, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
            previous: at1103.collapseState)
        #expect(!at1104.lifePageCoversThread)
        #expect(at1104.rootWidth >= MacColumnLayout.contentMin)
        #expect(at1104.detailWidth >= MacColumnLayout.lifeDetailMin)
    }

    @Test func sidebarDragSnapsBelow150OnReleaseAndReopensPast150() {
        #expect(
            MacColumnLayout.sidebarDrag(rawWidth: 140, startedCollapsed: false, isEnded: false, maxFitWidth: 320)
                == MacColumnLayout.sidebarMin)
        #expect(
            MacColumnLayout.sidebarDrag(rawWidth: 149, startedCollapsed: false, isEnded: true, maxFitWidth: 320)
                == nil)
        #expect(
            MacColumnLayout.sidebarDrag(rawWidth: 150, startedCollapsed: false, isEnded: true, maxFitWidth: 320)
                == MacColumnLayout.sidebarMin)
        #expect(
            MacColumnLayout.sidebarDrag(rawWidth: 150, startedCollapsed: true, isEnded: false, maxFitWidth: 320)
                == nil)
        #expect(
            MacColumnLayout.sidebarDrag(rawWidth: 151, startedCollapsed: true, isEnded: false, maxFitWidth: 320)
                == MacColumnLayout.sidebarMin)

        // Full out-and-back sequence from rail: once drag passes 150, startedCollapsed clears so pushing back below 150
        // holds at 200 while dragging and snaps back to rail on release (never jumping to saved width 320).
        var startedCollapsed = true
        let out160 = MacColumnLayout.sidebarDrag(
            rawWidth: 160, startedCollapsed: startedCollapsed, isEnded: false, maxFitWidth: 320)
        #expect(out160 == 200)
        if out160 != nil { startedCollapsed = false }

        let out210 = MacColumnLayout.sidebarDrag(
            rawWidth: 210, startedCollapsed: startedCollapsed, isEnded: false, maxFitWidth: 320)
        #expect(out210 == 210)

        let back140 = MacColumnLayout.sidebarDrag(
            rawWidth: 140, startedCollapsed: startedCollapsed, isEnded: false, maxFitWidth: 320)
        #expect(back140 == 200)

        let released90 = MacColumnLayout.sidebarDrag(
            rawWidth: 90, startedCollapsed: startedCollapsed, isEnded: true, maxFitWidth: 320)
        #expect(released90 == nil)
        #expect(!startedCollapsed)

        // Nudge on automatic rail without passing 150 keeps startedCollapsed == true so nothing overwrites saved choice.
        var nudgeStartedCollapsed = true
        let nudge100 = MacColumnLayout.sidebarDrag(
            rawWidth: 100, startedCollapsed: nudgeStartedCollapsed, isEnded: false, maxFitWidth: 320)
        #expect(nudge100 == nil)
        if nudge100 != nil { nudgeStartedCollapsed = false }
        let nudgeEnd = MacColumnLayout.sidebarDrag(
            rawWidth: 110, startedCollapsed: nudgeStartedCollapsed, isEnded: true, maxFitWidth: 320)
        #expect(nudgeEnd == nil)
        #expect(nudgeStartedCollapsed)
    }

    @Test func nonFiniteStoredWidthsClampSafely() {
        #expect(MacColumnLayout.clampSidebar(.nan) == MacColumnLayout.sidebarDefault)
        #expect(MacColumnLayout.clampSidebar(.infinity) == MacColumnLayout.sidebarDefault)
        #expect(MacColumnLayout.clampList(.nan) == MacColumnLayout.listDefault)
        #expect(MacColumnLayout.clampList(-.infinity) == MacColumnLayout.listDefault)
    }

    @Test func hiddenLifeSplitKeepsSameRootWidthWhenCoverOpens() {
        for width in [1000.0, 1100.0, 1263.0, 1280.0, 1300.0] {
            let split = MacColumnLayout.resolve(
                windowWidth: width, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit)
            let cover = MacColumnLayout.resolve(
                windowWidth: width, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .single)
            let settings = MacColumnLayout.resolve(
                windowWidth: width, chosenSidebarWidth: 238, userCollapsedSidebar: false,
                mode: .settings(chosenColumnWidth: MacColumnLayout.settingsColumnDefault))

            // Hidden tabs resolve against their own mode and user sidebar state, never Settings' forced-compact rail.
            let hiddenForSingle = MacColumnLayout.resolve(
                windowWidth: width, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
                previous: cover.collapseState)
            let hiddenForSettings = MacColumnLayout.resolve(
                windowWidth: width, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .lifeSplit,
                previous: settings.collapseState)
            #expect(hiddenForSingle.rootWidth == split.rootWidth)
            #expect(hiddenForSettings.rootWidth == split.rootWidth)
        }
    }

    @Test func settingsModeMatchesSpecWidthsAndRestoresTabsOnLeave() {
        let mode = MacColumnLayout.ContentMode.settings(chosenColumnWidth: MacColumnLayout.settingsColumnDefault)

        // 1280 with open tabs: 216 + 200 + 864.
        let at1280Open = MacColumnLayout.resolve(
            windowWidth: 1280, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(!at1280Open.isSidebarCompact)
        #expect(at1280Open.canExpandSidebar)
        #expect(at1280Open.sidebarWidth == 216)
        #expect(at1280Open.settingsColumnWidth == 200)
        #expect(at1280Open.settingsPaneWidth == 864)
        #expect(!at1280Open.isSettingsColumnFloating)

        // 1280 with user-collapsed icons: 72 + 216 + 992.
        let at1280Icons = MacColumnLayout.resolve(
            windowWidth: 1280, chosenSidebarWidth: 238, userCollapsedSidebar: true, mode: mode)
        #expect(at1280Icons.isSidebarCompact)
        #expect(at1280Icons.sidebarWidth == 72)
        #expect(at1280Icons.settingsColumnWidth == 216)
        #expect(at1280Icons.settingsPaneWidth == 992)

        // 1263: tabs fold to icons, column stays docked.
        let at1263 = MacColumnLayout.resolve(
            windowWidth: 1263, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(at1263.isSidebarCompact)
        #expect(!at1263.canExpandSidebar)
        #expect(!at1263.isSettingsColumnFloating)

        // 1100: 72 + 200 + 828, column docked.
        let at1100 = MacColumnLayout.resolve(
            windowWidth: 1100, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(at1100.sidebarWidth == 72)
        #expect(at1100.settingsColumnWidth == 200)
        #expect(at1100.settingsPaneWidth == 828)
        #expect(!at1100.isSettingsColumnFloating)

        // 1099 and 900: 72 + floating + pane.
        let at1099 = MacColumnLayout.resolve(
            windowWidth: 1099, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(at1099.isSettingsColumnFloating)
        #expect(at1099.settingsColumnWidth == 0)

        let at900 = MacColumnLayout.resolve(
            windowWidth: 900, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(at900.sidebarWidth == 72)
        #expect(at900.isSettingsColumnFloating)
        #expect(at900.settingsColumnWidth == 0)
        #expect(at900.settingsPaneWidth == 828)

        // Leaving Settings at 960 (inside normal sidebar hysteresis 948..971) restores expanded tabs immediately.
        let inSettings960 = MacColumnLayout.resolve(
            windowWidth: 960, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: mode)
        #expect(inSettings960.isSidebarCompact)
        #expect(!inSettings960.collapseState.sidebarAutoCollapsed)
        let afterLeaving960 = MacColumnLayout.resolve(
            windowWidth: 960, chosenSidebarWidth: 238, userCollapsedSidebar: false, mode: .single,
            previous: inSettings960.collapseState)
        #expect(!afterLeaving960.isSidebarCompact)
    }
}
