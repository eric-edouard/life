import LifeNavigation
import Testing

struct SettingsPageLayoutTests {
    @Test func macSettingsWidthsAtSpecWindowSizes() {
        let cases: [(window: Double, expectedPane: Double, expectedContent: Double, expectedColumn: Double)] = [
            // 900: rail 72 + floating column 0 -> pane 828 -> content 756 -> 2 x 350
            (900, 828, 756, 350),
            // 1000: rail 72 + floating column 0 -> pane 928 -> content 856 -> 2 x 400
            (1000, 928, 856, 400),
            // 1100: rail 72 + docked column 200 -> pane 828 -> content 756 -> 2 x 350
            (1100, 828, 756, 350),
            // 1280 (tabs open): sidebar 216 + column 200 -> pane 864 -> content 792 -> 2 x 368
            (1280, 864, 792, 368),
            // 1440 (tabs open): sidebar 238 + column 216 -> pane 986 -> content 914 -> 2 x 429
            (1440, 986, 914, 429),
        ]

        for entry in cases {
            let shell = MacColumnLayout.resolve(
                windowWidth: entry.window,
                chosenSidebarWidth: MacColumnLayout.sidebarDefault,
                userCollapsedSidebar: false,
                mode: .settings(chosenColumnWidth: MacColumnLayout.settingsColumnDefault)
            )
            #expect(shell.settingsPaneWidth == entry.expectedPane)

            let wide = SettingsPageLayout.resolve(paneWidth: shell.settingsPaneWidth, isWidePage: true)
            #expect(wide.isTwoColumns)
            #expect(wide.contentWidth == entry.expectedContent)
            #expect(wide.columnWidth == entry.expectedColumn)
            #expect(wide.columnGap == SettingsPageLayout.twoColumnGap)
            #expect(wide.maxContentWidth == SettingsPageLayout.twoColumnMaxWidth)

            let narrow = SettingsPageLayout.resolve(paneWidth: shell.settingsPaneWidth, isWidePage: false)
            #expect(!narrow.isTwoColumns)
            #expect(narrow.contentWidth == SettingsPageLayout.singleColumnMaxWidth)
            #expect(narrow.columnWidth == SettingsPageLayout.singleColumnMaxWidth)
            #expect(narrow.columnGap == 0)
        }
    }

    @Test func twoColumnsCollapseBelowThresholdAndUseHysteresisOnWidening() {
        let inset = SettingsPageLayout.horizontalInset * 2
        // Fresh at exact threshold (700 content) -> two columns
        let atThreshold = SettingsPageLayout.resolve(paneWidth: 700 + inset, isWidePage: true)
        #expect(atThreshold.isTwoColumns)
        #expect(!atThreshold.isSingleColumnCollapsed)
        #expect(atThreshold.columnWidth == 322)

        // Dropping 1 pt below 700 collapses to one column capped at 560
        let collapsed = SettingsPageLayout.resolve(
            paneWidth: 699 + inset, isWidePage: true, wasSingleColumnCollapsed: atThreshold.isSingleColumnCollapsed)
        #expect(!collapsed.isTwoColumns)
        #expect(collapsed.isSingleColumnCollapsed)
        #expect(collapsed.contentWidth == SettingsPageLayout.singleColumnMaxWidth)

        // Widening back into the 24 pt hysteresis band (700...723) stays one column (no flicker)
        let insideBand = SettingsPageLayout.resolve(
            paneWidth: 723 + inset, isWidePage: true, wasSingleColumnCollapsed: collapsed.isSingleColumnCollapsed)
        #expect(!insideBand.isTwoColumns)
        #expect(insideBand.isSingleColumnCollapsed)

        // Reaching 724 re-expands to two columns
        let reopened = SettingsPageLayout.resolve(
            paneWidth: 724 + inset, isWidePage: true, wasSingleColumnCollapsed: insideBand.isSingleColumnCollapsed)
        #expect(reopened.isTwoColumns)
        #expect(!reopened.isSingleColumnCollapsed)
    }

    @Test func widePageCapsAt1000AndAccessibilityTypeForcesOneColumn() {
        let huge = SettingsPageLayout.resolve(paneWidth: 1600, isWidePage: true)
        #expect(huge.isTwoColumns)
        #expect(huge.contentWidth == 1000)
        #expect(huge.columnWidth == 472)

        let a11y = SettingsPageLayout.resolve(
            paneWidth: 1600, isWidePage: true, forcesSingleColumnForTypeSize: true)
        #expect(!a11y.isTwoColumns)
        #expect(a11y.contentWidth == 560)
    }
}
