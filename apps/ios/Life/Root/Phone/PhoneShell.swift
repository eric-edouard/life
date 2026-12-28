import SwiftUI

extension RootView {
    static var showsDetailBesideRoot: Bool { false }

    func authenticated<Phone: View>(@ViewBuilder phone: () -> Phone) -> Phone { phone() }
}

extension Binding where Value == [OutsideThreadDoor.Shown] {
    var rootStack: Self { self }
}

extension View {
    func presentedPage(_ route: OutsideThread, close: @escaping () -> Void) -> Self { self }
}

extension View {
    func searchPageBackground() -> Self { self }
}
