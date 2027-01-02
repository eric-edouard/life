import LifeNavigation
import LifeSettingsMeta
import Testing

struct SettingsPageLayoutTests {
    @Test func macSettingsWidthsAtSpecWindowSizes() {
        struct WidthCase {
            let window: Double
            let collapsed: Bool
            let expectedPane: Double
            let expectedContent: Double
            let expectedColumn: Double
        }

        let cases: [WidthCase] = [
            // 900: rail 72 + floating column 0 -> pane 828 -> content 756 -> 2 x 350
            WidthCase(window: 900, collapsed: false, expectedPane: 828, expectedContent: 756, expectedColumn: 350),
            // 1000: rail 72 + floating column 0 -> pane 928 -> content 856 -> 2 x 400
            WidthCase(window: 1000, collapsed: false, expectedPane: 928, expectedContent: 856, expectedColumn: 400),
            // 1100: rail 72 + docked column 200 -> pane 828 -> content 756 -> 2 x 350
            WidthCase(window: 1100, collapsed: false, expectedPane: 828, expectedContent: 756, expectedColumn: 350),
            // 1280 (tabs open): sidebar 216 + column 200 -> pane 864 -> content 792 -> 2 x 368
            WidthCase(window: 1280, collapsed: false, expectedPane: 864, expectedContent: 792, expectedColumn: 368),
            // 1280 (tabs folded): rail 72 + column 216 -> pane 992 -> content 920 -> 2 x 432
            WidthCase(window: 1280, collapsed: true, expectedPane: 992, expectedContent: 920, expectedColumn: 432),
            // 1440 (tabs open): sidebar 238 + column 216 -> pane 986 -> content 914 -> 2 x 429
            WidthCase(window: 1440, collapsed: false, expectedPane: 986, expectedContent: 914, expectedColumn: 429),
            // 1440 (tabs folded): rail 72 + column 216 -> pane 1152 -> content 1000 -> 2 x 472
            WidthCase(window: 1440, collapsed: true, expectedPane: 1152, expectedContent: 1000, expectedColumn: 472),
            // 1920 (tabs open): sidebar 238 + column 216 -> pane 1466 -> content 1000 -> 2 x 472
            WidthCase(window: 1920, collapsed: false, expectedPane: 1466, expectedContent: 1000, expectedColumn: 472),
            // 1920 (tabs folded): rail 72 + column 216 -> pane 1632 -> content 1000 -> 2 x 472
            WidthCase(window: 1920, collapsed: true, expectedPane: 1632, expectedContent: 1000, expectedColumn: 472),
        ]

        for entry in cases {
            let shell = MacColumnLayout.resolve(
                windowWidth: entry.window,
                chosenSidebarWidth: MacColumnLayout.sidebarDefault,
                userCollapsedSidebar: entry.collapsed,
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

    @Test func twoColumnsCollapseBelowThresholdAndAtAccessibilityTypeSizes() {
        let inset = SettingsPageLayout.horizontalInset * 2
        let atThreshold = SettingsPageLayout.resolve(paneWidth: 700 + inset, isWidePage: true)
        #expect(atThreshold.isTwoColumns)
        #expect(atThreshold.columnWidth == 322)

        let belowThreshold = SettingsPageLayout.resolve(paneWidth: 699 + inset, isWidePage: true)
        #expect(!belowThreshold.isTwoColumns)
        #expect(belowThreshold.contentWidth == SettingsPageLayout.singleColumnMaxWidth)

        let a11y = SettingsPageLayout.resolve(
            paneWidth: 1600, isWidePage: true, forcesSingleColumnForTypeSize: true)
        #expect(!a11y.isTwoColumns)
        #expect(a11y.contentWidth == SettingsPageLayout.singleColumnMaxWidth)
    }

    @Test func namedPlaceTilesStandFourOrThreeAcrossWhileTheyFit() {
        let across = { (count: Int, pane: Double, isLarge: Bool) in
            SettingsPageLayout.tilesAcross(count: count, paneWidth: pane, spacing: 10, isAccessibilitySize: isLarge)
        }
        for pane in [828.0, 864, 992, 1300] {
            #expect(across(3, pane, false) == 3)
            #expect(across(5, pane, false) == 4)
            #expect(across(2, pane, false) == 4)
        }
        // One column of page: two across, as on the phone.
        #expect(across(5, 700, false) == 2)
        #expect(across(5, 992, true) == 1)
    }
}
