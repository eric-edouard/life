import LifeNavigation
import Testing

struct MacTitlebarDoubleClickTests {
    @Test func preferenceMappingHonorsMacOSDoubleClickSetting() {
        #expect(MacTitlebarDoubleClick.action(for: nil) == .zoom)
        #expect(MacTitlebarDoubleClick.action(for: "") == .zoom)
        #expect(MacTitlebarDoubleClick.action(for: "Maximize") == .zoom)
        #expect(MacTitlebarDoubleClick.action(for: "Fill") == .zoom)
        #expect(MacTitlebarDoubleClick.action(for: "Minimize") == .minimize)
        #expect(MacTitlebarDoubleClick.action(for: "None") == .none)
        #expect(MacTitlebarDoubleClick.action(for: "  minimize  ") == .minimize)
        #expect(MacTitlebarDoubleClick.action(for: "UnknownFutureValue") == .zoom)
    }

    @Test func topStripAcceptsAllColumnsAndRejectsBelowStripOrFullScreen() {
        let dividers = MacTitlebarDoubleClick.dividerPositions(
            canExpandSidebar: true,
            sidebarWidth: 238,
            isListMode: true,
            rootWidth: 340)
        #expect(dividers == [238, 578])

        // Sidebar, middle list column, and right detail column all accept top-strip double clicks.
        for x in [120.0, 400.0, 820.0] {
            #expect(
                MacTitlebarDoubleClick.shouldHandle(
                    x: x, y: 14, topSafeArea: 0, isFullScreen: false, dividerXs: dividers))
            #expect(
                MacTitlebarDoubleClick.shouldHandle(
                    x: x, y: MacTitlebarDoubleClick.stripHeight, topSafeArea: 0, isFullScreen: false,
                    dividerXs: dividers))
            #expect(
                !MacTitlebarDoubleClick.shouldHandle(
                    x: x, y: MacTitlebarDoubleClick.stripHeight + 1, topSafeArea: 0, isFullScreen: false,
                    dividerXs: dividers))
        }

        // Full screen never handles titlebar double click.
        #expect(
            !MacTitlebarDoubleClick.shouldHandle(
                x: 400, y: 14, topSafeArea: 0, isFullScreen: true, dividerXs: dividers))

        // Negative or non-finite coordinates are rejected.
        #expect(
            !MacTitlebarDoubleClick.shouldHandle(
                x: 400, y: -1, topSafeArea: 0, isFullScreen: false, dividerXs: dividers))
        #expect(
            !MacTitlebarDoubleClick.shouldHandle(
                x: .nan, y: 14, topSafeArea: 0, isFullScreen: false, dividerXs: dividers))
    }

    @Test func columnDividersAreExcludedSoDoubleClickResetsWidth() {
        let dividers = MacTitlebarDoubleClick.dividerPositions(
            canExpandSidebar: true,
            sidebarWidth: 238,
            isListMode: true,
            rootWidth: 340)

        for dividerX in dividers {
            #expect(
                !MacTitlebarDoubleClick.shouldHandle(
                    x: dividerX, y: 14, topSafeArea: 0, isFullScreen: false, dividerXs: dividers))
            #expect(
                !MacTitlebarDoubleClick.shouldHandle(
                    x: dividerX - MacTitlebarDoubleClick.dividerHalfWidth, y: 14, topSafeArea: 0, isFullScreen: false,
                    dividerXs: dividers))
            #expect(
                !MacTitlebarDoubleClick.shouldHandle(
                    x: dividerX + MacTitlebarDoubleClick.dividerHalfWidth, y: 14, topSafeArea: 0, isFullScreen: false,
                    dividerXs: dividers))
            #expect(
                MacTitlebarDoubleClick.shouldHandle(
                    x: dividerX + MacTitlebarDoubleClick.dividerHalfWidth + 1, y: 14, topSafeArea: 0,
                    isFullScreen: false, dividerXs: dividers))
        }
    }

    @Test func singlePaneAndCollapsedSidebarOnlyExcludeActiveDividers() {
        let noDividers = MacTitlebarDoubleClick.dividerPositions(
            canExpandSidebar: false,
            sidebarWidth: 72,
            isListMode: false,
            rootWidth: 828)
        #expect(noDividers.isEmpty)
        #expect(
            MacTitlebarDoubleClick.shouldHandle(
                x: 72, y: 14, topSafeArea: 0, isFullScreen: false, dividerXs: noDividers))

        let sidebarOnly = MacTitlebarDoubleClick.dividerPositions(
            canExpandSidebar: true,
            sidebarWidth: 238,
            isListMode: false,
            rootWidth: 962)
        #expect(sidebarOnly == [238])
    }

    @Test func largerTopSafeAreaExtendsStripHeight() {
        #expect(
            MacTitlebarDoubleClick.shouldHandle(
                x: 400, y: 60, topSafeArea: 64, isFullScreen: false, dividerXs: []))
        #expect(
            !MacTitlebarDoubleClick.shouldHandle(
                x: 400, y: 65, topSafeArea: 64, isFullScreen: false, dividerXs: []))
    }
}
