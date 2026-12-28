import SwiftUI

extension SettingsPageView {
    func destinationContent<Content: View>(@ViewBuilder shared: () -> Content) -> Content { shared() }
}
