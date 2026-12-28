import LifeNavigation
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
        case .settings(.some(.reconnectNetwork)):
            return false
        case .settings(.some(let place)):
            ensureSettingsOpen(animated: animated, zoom: zoom)
            openResolvedSettingsPlace(place)
            return true
        case .settingsPage(let targetPath):
            if let settingsIdx = settingsHomeIndex {
                let hasPendantAbove = path(of: selectedTab)
                    .dropFirst(settingsIdx + 1)
                    .contains { if case .pendant = $0.what { true } else { false } }
                guard hasPendantAbove else { return false }
                keepPages(settingsIdx + 1, in: selectedTab)
                openRaw(.settingsPage(targetPath), animated: false, zoom: .system, closed: closed)
                return true
            }
            ensureSettingsOpen(animated: animated, zoom: zoom)
            openRaw(.settingsPage(targetPath), animated: false, zoom: .system, closed: closed)
            return true
        default:
            return false
        }
    }

    func replaceSettingsOnPlatform(with what: OutsideThread) -> Bool {
        switch what {
        case .settings(.some(.reconnectNetwork)):
            return false
        case .settings(.some(let place)):
            replaceRaw(with: .settings(nil))
            openResolvedSettingsPlace(place)
            return true
        case .settingsPage(let path):
            replaceRaw(with: .settings(nil))
            openRaw(.settingsPage(path), animated: false, zoom: .system)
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
            openRaw(.settingsPage(path), animated: false, zoom: .system)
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
            openRaw(.settingsPage(path), animated: false, zoom: .system)
        case .computerBackup:
            open(.computerBackup, zoom: .system)
        case .finishAtComputer(let step):
            open(.finishAtComputer(step), zoom: .system)
        case .setupStep(let id, let isRepair):
            open(.setupStep(.init(id: id, isRepair: isRepair)), zoom: .system)
        }
    }

    /// Resolves a queued `SettingsPlace` once `settingsRead.value` is available (cold-start retry).
    func resolvePendingSettingsPlace(in view: SettingsView?) {
        guard let place = pendingSettingsPlace else { return }
        switch place {
        case .phone(let page):
            pendingSettingsPlace = nil
            let steps = SettingsLinks.pages[page.rawValue] ?? [.phone(page)]
            pushSettingsSteps(steps)
        case .reconnectNetwork:
            pendingSettingsPlace = nil
        case .setting(let key):
            guard let found = SettingsMap.place(of: key, in: view) else {
                if view != nil { pendingSettingsPlace = nil }
                return
            }
            pendingSettingsPlace = nil
            pushSettingsSteps(found.path)
            if let setting = found.setting.flatMap({ view?.setting($0) }) {
                openSetting(setting, zoom: .system)
            }
        }
    }

    func resignFirstResponderForSettings() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func ensureSettingsOpen(animated: Bool, zoom: ZoomOrigin) {
        if let index = settingsHomeIndex {
            keepPages(index + 1, in: selectedTab)
        } else {
            if let cover = coverIndex { keepPages(cover, in: selectedTab) }
            openRaw(.settings(nil), animated: animated, zoom: zoom)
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
            openRaw(.settingsPage(step), animated: false, zoom: .system)
        }
    }
}
