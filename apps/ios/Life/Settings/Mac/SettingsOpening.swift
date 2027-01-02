import LifeNavigation
import LifeSettingsMeta
import LifeWire
import SwiftUI
import UIKit

extension OutsideThreadDoor {
    /// Mac keeps one unified Settings cover: `.settings(place)` (except `.reconnectNetwork` sign-in sheets) and any
    /// lone `.settingsPage` open `.settings(nil)` plus the target page(s) inside the Settings pane.
    func openSettingsOnPlatform(
        _ what: OutsideThread, animated: Bool, zoom: ZoomOrigin, closed: (() -> Void)?
    ) -> Bool {
        switch what {
        case .settings(.root(.some(.reconnectNetwork))):
            return false
        case .settings(.root(.some(let place))):
            ensureSettingsOpen(animated: animated, zoom: zoom)
            openResolvedSettingsPlace(place)
            return true
        case .settings(.page(let targetPath)):
            if let settingsIdx = settingsHomeIndex {
                let hasPendantAbove = path(of: selectedTab)
                    .dropFirst(settingsIdx + 1)
                    .contains { if case .pendant(.home) = $0.what { true } else { false } }
                if hasPendantAbove {
                    keepPages(settingsIdx + 1, in: selectedTab)
                } else if SettingsColumnRow.macPath(targetPath) == targetPath {
                    return false
                }
                openSettingsStep(targetPath, closed: closed)
                return true
            }
            ensureSettingsOpen(animated: animated, zoom: zoom)
            openSettingsStep(targetPath, closed: closed)
            return true
        default:
            return false
        }
    }

    func replaceSettingsOnPlatform(with what: OutsideThread) -> Bool {
        switch what {
        case .settings(.root(.some(.reconnectNetwork))):
            return false
        case .settings(.root(.some(let place))):
            replaceRaw(with: .settings(.root(nil)))
            openResolvedSettingsPlace(place)
            return true
        case .settings(.page(let path)):
            replaceRaw(with: .settings(.root(nil)))
            openSettingsStep(path)
            return true
        default:
            return false
        }
    }

    /// Selects a top-level column row or Overview (`nil`), clearing any previous area/deeper pages first.
    func openSettingsFromColumn(_ path: SettingsPath?) {
        pendingSettingsPlace = nil
        resignFirstResponderForSettings()
        if let index = settingsHomeIndex {
            keepPages(index + 1, in: selectedTab)
        } else {
            ensureSettingsOpen(animated: false, zoom: .system)
        }
        if let path {
            openSettingsStep(path)
        }
    }

    func openSettingsFromToast(_ path: SettingsPath) {
        openSettingsFromColumn(path)
    }

    /// Opens a `SettingsFind` search result in the Settings pane, clearing any prior area/deeper pages first.
    func openSettingsSearchResult(_ found: SettingsFind, in view: SettingsView?) {
        pendingSettingsPlace = nil
        resignFirstResponderForSettings()
        if let index = settingsHomeIndex {
            keepPages(index + 1, in: selectedTab)
        } else {
            ensureSettingsOpen(animated: false, zoom: .system)
        }
        openSettings(found, in: view, zoom: .system)
    }

    /// Opens a destination from an Overview panel chip, clearing any prior Settings suffix first.
    func openSettingsFromOverview(_ destination: OverviewBridge.Destination) {
        resignFirstResponderForSettings()
        switch destination {
        case .settings(let path):
            if let index = settingsHomeIndex {
                keepPages(index + 1, in: selectedTab)
            }
            openSettingsStep(path)
        case .computerBackup:
            open(.computer(.backup), zoom: .system)
        case .finishAtComputer(let step):
            open(.settings(.finishAtComputer(step)), zoom: .system)
        case .setupStep(let id, let isRepair):
            open(.settings(.setupStep(.init(id: id, isRepair: isRepair))), zoom: .system)
        }
    }

    /// Resolves a queued `SettingsPlace` once a read places it, however many failed before. False when Life answered
    /// (`isFresh`) and has nothing of that name.
    func resolvePendingSettingsPlace(in view: SettingsView?, isFresh: Bool) -> Bool {
        guard let place = pendingSettingsPlace else { return true }
        switch place {
        case .phone(let page):
            pendingSettingsPlace = nil
            let steps = SettingsLinks.pages[page.rawValue] ?? [.phone(page)]
            pushSettingsSteps(steps)
        case .reconnectNetwork:
            pendingSettingsPlace = nil
        case .setting(let key):
            switch SettingsMap.linkEnd(of: key, in: view, isFresh: isFresh) {
            case .waits: break
            case .isNowhere:
                pendingSettingsPlace = nil
                return false
            case .opens(let found):
                pendingSettingsPlace = nil
                pushSettingsSteps(found.path)
                if let setting = found.setting.flatMap({ view?.setting($0) }) {
                    openSetting(setting, zoom: .system)
                }
            }
        }
        return true
    }

    func resignFirstResponderForSettings() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func ensureSettingsOpen(animated: Bool, zoom: ZoomOrigin) {
        if let index = settingsHomeIndex {
            keepPages(index + 1, in: selectedTab)
        } else {
            if let cover = coverIndex { keepPages(cover, in: selectedTab) }
            openRaw(.settings(.root(nil)), animated: animated, zoom: zoom)
        }
    }

    private func openResolvedSettingsPlace(_ place: SettingsPlace) {
        switch place {
        case .phone(let page):
            pendingSettingsPlace = nil
            let steps = SettingsLinks.pages[page.rawValue] ?? [.phone(page)]
            pushSettingsSteps(steps)
        case .setting:
            pendingSettingsPlace = place
        case .reconnectNetwork:
            break
        }
    }

    private func pushSettingsSteps(_ steps: [SettingsPath]) {
        guard !steps.isEmpty else { return }
        if let index = settingsHomeIndex {
            keepPages(index + 1, in: selectedTab)
        }
        for step in steps {
            openSettingsStep(step)
        }
    }

    /// Opens `step` over the Settings pages shown, where `SettingsColumnRow.macPages` says it lands.
    private func openSettingsStep(_ step: SettingsPath, closed: (() -> Void)? = nil) {
        guard let home = settingsHomeIndex else {
            openRaw(
                .settings(.page(SettingsColumnRow.macPath(step))), animated: false, zoom: .system, closed: closed)
            return
        }
        let shown = path(of: selectedTab).enumerated().dropFirst(home + 1)
            .compactMap { index, shown -> (index: Int, page: SettingsPath)? in
                if case .settings(.page(let page)) = shown.what { (index, page) } else { nil }
            }
        let pages = shown.map(\.page)
        let next = SettingsColumnRow.macPages(pages, adding: step)
        let kept = zip(pages, next).prefix { $0 == $1 }.count
        if kept < pages.count { keepPages(shown[kept].index, in: selectedTab) }
        for page in next.dropFirst(kept) {
            openRaw(.settings(.page(page)), animated: false, zoom: .system, closed: closed)
        }
    }
}
