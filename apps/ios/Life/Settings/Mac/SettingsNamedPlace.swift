import CaptureTypes
import LifeActions
import LifeMessaging
import LifeNavigation
import LifeSettingsMeta
import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The area's page already holds its named place: no row leads to it.
func namedPlaceRow<Content: View>(@ViewBuilder _: () -> Content) -> EmptyView { EmptyView() }

/// The column's one "Changed by you" stands in for every page's row.
func changedByYouRow<Content: View>(@ViewBuilder _: () -> Content) -> EmptyView { EmptyView() }

/// Developer is a row of the column.
func developerTile<Content: View>(@ViewBuilder _: () -> Content) -> EmptyView { EmptyView() }

/// Only a paired phone can approve Unlock: Security says how it is.
func unlockFromPhoneControl<Content: View>(@ViewBuilder _: () -> Content) -> EmptyView { EmptyView() }

/// The area's named place, in place under its page's columns.
func namedPlaceBelow(_ area: SettingsArea) -> some View { MacNamedPlace(area: area) }

/// How a named place's tiles stand: equal widths, three or four across while they fit, picture over words.
struct PlaceTileFit: DynamicProperty {
    @Environment(\.macSettingsPaneWidth) private var paneWidth

    nonisolated static func placeWords(_ words: LayoutSubview, in bounds: CGRect, proposal: ProposedViewSize) {
        let top = bounds.minY + Metrics.Settings.tilePicture + Metrics.Spacing.m
        words.place(at: CGPoint(x: bounds.minX, y: top), proposal: proposal)
    }

    func across(of count: Int, spacing: CGFloat, isAccessibilitySize: Bool) -> Int {
        SettingsPageLayout.tilesAcross(
            count: count, paneWidth: Double(paneWidth), spacing: Double(spacing),
            isAccessibilitySize: isAccessibilitySize)
    }

    func isStacked(isAccessibilitySize _: Bool) -> Bool { true }

    /// Keeps a last row's tiles as wide as the others.
    func filler(_ missing: Int) -> some View {
        ForEach(0..<max(0, missing), id: \.self) { _ in Color.clear }
    }
}

private struct MacNamedPlace: View {
    let area: SettingsArea
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeStore.self) private var life

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            switch area {
            case .computer: computer
            case .interruptions, .automation, .privacy: more
            case .aiUsage: ai
            case .phone: MacPhonePlace(life: life)
            case .pendant, .security: EmptyView()
            }
        }
        .padding(.top, Metrics.Spacing.xl)
    }

    private var title: some View {
        SettingsGroupTitle(title: area.placeTitle).padding(.bottom, Metrics.Spacing.m)
    }

    /// Its Connection tile says something before any read, so this one place never waits for it.
    private var computer: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            title
            ConnectionAndSetupTiles()
            if settings.value == nil {
                // Out of reach, the Computer page's own card already says so.
                if !life.isOutOfReach { ReadWait(state: settings[""]) }
            } else {
                settingsColumns {
                    ConnectionAndSetupWaiting()
                } second: {
                    ConnectionAndSetupRest()
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .modifier(ConnectionAndSetupReads())
    }

    /// The area's own page already says that the settings aren't read, or that they are the last known.
    private var more: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if settings.value != nil {
                title
                LastKnownLine()
                SettingsMoreTiles(area: area)
                settingsColumns {
                    SettingsMoreOwnRows(area: area)
                } second: {
                    SettingsMoreFoot(area: area)
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .modifier(SettingsMoreReads(area: area))
    }

    private var ai: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if let view = settings.value {
                title
                LastKnownLine()
                AIPlaceTiles(view: view)
                settingsColumns {
                    AIPlaceRest()
                } second: {
                    AIPlaceLimits()
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .modifier(AIMoreReads())
    }
}

private struct MacPhonePlace: View {
    let life: LifeStore
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(MessagingStore.self) private var messaging
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if settings.value != nil {
                SettingsGroupTitle(title: SettingsArea.phone.placeTitle).padding(.bottom, Metrics.Spacing.m)
                LastKnownLine()
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    PhoneMoreTiles(
                        values: .now(
                            life: life, messaging: messaging, onboarding: onboarding, sync: sync, capture: capture))
                }
                settingsColumns {
                    EmptyView()
                } second: {
                    PhoneMoreFoot()
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .modifier(PhoneMoreReads(life: life))
    }
}

extension ComputerStill {
    /// Screen control and the live preview belong to the paired phone.
    var body: some View {
        let asleep = state.power == .asleep
        return VStack(spacing: Metrics.Spacing.m) {
            LaptopPicture(
                screen: asleep ? .dark : state.isLocked == true ? .locked : .life,
                lock: lock, isShutLid: asleep, isDimmed: asleep
            )
            .padding(.horizontal, isBesideKeys ? Metrics.Spacing.zero : Metrics.Settings.computerSide)
            .frame(maxWidth: Metrics.Settings.computer)
            if state.power == .awake && !isOutOfReach {
                SettingsNoteLine(text: "Use Life on your phone to control this screen.")
            }
        }
    }
}
