import SwiftUI

extension RootView {
    static var showsDetailBesideRoot: Bool { false }
    static func shellLayout(width: UserInterfaceSizeClass?, rail: HorizontalEdge?) -> PhoneLayout {
        PhoneLayout(width: width, rail: rail)
    }

    func authenticated<Phone: View>(state _: RootViewState, @ViewBuilder phone: () -> Phone) -> Phone { phone() }

    func lifeRoot<Content: View, Phone: View>(content _: () -> Content, phone: () -> Phone) -> Phone { phone() }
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
