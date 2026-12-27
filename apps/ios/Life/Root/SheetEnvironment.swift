import Library
import LifeUI
import LifeWire
import SwiftUI

/// Captures the presenting view's stores and custom environment values so a Mac Catalyst `.sheet` or
/// `.fullScreenCover` already holds them when `PresentationHostingController.init` evaluates
/// `bridgedPresentation` before `SheetBridge` attaches the parent graph. No-op on iPhone.
struct ModalSheetEnvironment: DynamicProperty {
    #if targetEnvironment(macCatalyst)
        @Environment(CaptureStore.self) private var capture: CaptureStore?
        @Environment(\.library) private var library
        @Environment(SyncStore.self) private var sync: SyncStore?
        @Environment(PlaybackStore.self) private var playback: PlaybackStore?
        @Environment(AppleHealthReader.self) private var appleHealth: AppleHealthReader?
        @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
        @Environment(\.facePictures) private var facePictures
        @Environment(\.designCatalog) private var designCatalog
        @Environment(\.draftFileOpening) private var draftFileOpening
        @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
        @Environment(\.phoneLayout) private var phoneLayout
        @Environment(\.softwareKeyboardUp) private var softwareKeyboardUp
        @Environment(\.openURL) private var openURL
    #endif

    @ViewBuilder
    func apply<V: View>(
        to content: V, life: LifeStore, door: OutsideThreadDoor, pageZoom: Namespace.ID?
    ) -> some View {
        #if targetEnvironment(macCatalyst)
            content
                .environment(capture)
                .environment(\.library, library)
                .environment(sync)
                .environment(life)
                .environment(playback)
                .environment(appleHealth)
                .environment(onboarding)
                .environment(\.facePictures, facePictures)
                .stores(in: life)
                .environment(door)
                .environment(\.designCatalog, designCatalog)
                .environment(\.draftFileOpening, draftFileOpening)
                .environment(\.pageZoom, pageZoom)
                .environment(\.hasTrailingSideBar, hasTrailingSideBar)
                .environment(\.phoneLayout, phoneLayout)
                .environment(\.softwareKeyboardUp, softwareKeyboardUp)
                .environment(\.openURL, openURL)
        #else
            content
        #endif
    }
}

extension View {
    /// Mirrors root-only environment values outside `ModalLevel(level: 0)` on Mac Catalyst so sheets
    /// (including nested sheets) inherit the live values instead of defaults. No-op on iPhone.
    @ViewBuilder
    func catalystModalEnvironment(
        designCatalog: DesignCatalog,
        draftFileOpening: DraftFileOpening,
        pageZoom: Namespace.ID
    ) -> some View {
        #if targetEnvironment(macCatalyst)
            environment(\.designCatalog, designCatalog)
                .environment(\.draftFileOpening, draftFileOpening)
                .environment(\.pageZoom, pageZoom)
        #else
            self
        #endif
    }
}
