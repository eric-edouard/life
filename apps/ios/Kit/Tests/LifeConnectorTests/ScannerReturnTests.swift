import Foundation
import LifeNavigation
import LifeOnboarding
import Testing

/// The scan that waits for him to come back from iPhone Settings, over the app's real pages.
@MainActor @Suite struct ScannerReturnTests {
    enum Scanner: CaseIterable { case pushedPage, settingsSheet, sheetOverPage }
    enum Meanwhile: CaseIterable { case linkToSettings, linkToAsk, chatNotification, longAway, sheetOverIt }

    private let pages = TabbedPages<FakePage> { _ in /* made-up pages keep no files */ }

    private func open(_ scanner: Scanner) {
        pages.selectedTab = .search
        switch scanner {
        case .pushedPage: pages.open(.person)
        case .settingsSheet:
            pages.open(.settings)
            pages.settingsPath = [SettingsStep(.phone(.pair))]
        case .sheetOverPage:
            pages.open(.person)
            pages.open(.forward)
        }
    }

    /// Refused, sent to Settings, allowed there; `meanwhile` happens before the app is active again. How often it scans.
    private func scans(_ scanner: Scanner, meanwhile: () -> Void) async -> Int {
        var access = CameraAccess.denied
        var scans = 0
        let camera = ScannerCamera(read: { access }, ask: { access }, openSettings: { access = .allowed })
        camera.front = { [pages] in pages.front }
        open(scanner)
        camera.tap { scans += 1 }
        for _ in 0..<20 { await Task.yield() }
        camera.tap { scans += 1 }
        meanwhile()
        camera.returned { scans += 1 }
        // Going back to the page later starts nothing either.
        camera.returned { scans += 1 }
        #expect(camera.problem == nil)
        return scans
    }

    @Test(arguments: Scanner.allCases) func theSamePageInFrontScansOnce(_ scanner: Scanner) async {
        #expect(await scans(scanner) { /* only Settings */  } == 1)
    }

    @Test(arguments: Scanner.allCases, Meanwhile.allCases)
    func anotherPageInFrontScansNothing(_ scanner: Scanner, _ meanwhile: Meanwhile) async {
        let count = await scans(scanner) {
            switch meanwhile {
            // The same place again is a new page: he asked for that one.
            case .linkToSettings:
                pages.replace(with: .settings)
                pages.settingsPath = [SettingsStep(.phone(.pair))]
            case .linkToAsk: pages.replace(with: .ask(UUID()))
            case .chatNotification: pages.replace(with: .chat)
            case .longAway:
                // Back after five minutes on another tab; a sheet covers every tab and stays in front.
                pages.wentAway(at: Date(timeIntervalSince1970: 0))
                pages.cameBack(at: Date(timeIntervalSince1970: 3600))
            case .sheetOverIt: pages.open(.forward)
            }
        }
        #expect(count == (meanwhile == .longAway && scanner != .pushedPage ? 1 : 0))
    }

    @Test func anotherSettingsPageOverItScansNothing() async {
        let count = await scans(.settingsSheet) { pages.settingsPath.append(SettingsStep(.area(.computer))) }
        #expect(count == 0)
    }

    /// iOS closes the app when he changes the camera: the page opens afresh, with the camera already allowed.
    @Test func aColdStartScansNothingByItself() {
        var scans = 0
        let camera = ScannerCamera(read: { .allowed }, ask: { .allowed }, openSettings: {})
        camera.front = { [pages] in pages.front }
        open(.settingsSheet)
        camera.returned { scans += 1 }
        #expect(scans == 0 && camera.problem == nil)
    }

    @Test func anAnswerAfterThePageChangedScansNothing() async {
        var scans = 0
        let camera = ScannerCamera(
            read: { .notAsked },
            ask: { [pages] in
                pages.replace(with: .chat)
                return .allowed
            }, openSettings: {})
        camera.front = { [pages] in pages.front }
        open(.pushedPage)
        camera.tap { scans += 1 }
        for _ in 0..<20 { await Task.yield() }
        #expect(scans == 0)
    }
}
