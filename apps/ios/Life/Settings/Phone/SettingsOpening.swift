import LifeNavigation
import SwiftUI

extension OutsideThreadDoor {
    /// Phone keeps the existing modal Settings sheet and standalone pushed Settings pages.
    func openSettingsOnPlatform(
        _ what: OutsideThread, animated _: Bool, zoom _: ZoomOrigin, closed _: (() -> Void)?
    ) -> Bool {
        false
    }

    func replaceSettingsOnPlatform(with _: OutsideThread) -> Bool {
        false
    }

    func openSettingsFromToast(_ path: SettingsPath) {
        openSettings(path, zoom: .system)
    }
}
