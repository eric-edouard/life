import LifeUI
import SwiftUI

struct DesktopPage<BottomBar: View>: View {
    let page: OutsideThreadDoor.Shown
    let life: LifeStore
    let bottomBar: (OutsideThreadDoor.Shown, Binding<TranslationReview?>) -> BottomBar
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        RoutePageContent.view(for: page.what, life: life)
            .id(page.id)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg)
            .dictationBarOverFoot()
            .modifier(
                BarWithTranslationReview { review in
                    if page.tab == .life, door.isLifeRootCovered, page.what.isFieldPage {
                        bottomBar(page, review)
                    }
                }
            )
            .environment(\.pageID, page.id)
            .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
            .toastsUnderHeader()
    }
}
