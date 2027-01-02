import LifeSettingsMeta

#if DEBUG
    import LifeNavigation
    import LifeUI
    import LifeWire
    import SwiftUI

    /// Settings' glass controls and pictures, over made-up values.
    extension CatalogView {
        var settingsPictureSamples: [Sample] {
            [
                Sample("ChoiceSelector", route: ("settings-pictures", 0)) { SelectorSample() },
                Sample("GlassKey", route: ("settings-pictures", 1)) {
                    HStack {
                        GlassKey(title: "Undo") { /* made up */  }
                        GlassKey(title: "Add exception", mark: .plus) { /* made up */  }
                        GlassKey(title: "Undo", isDisabled: true) { /* made up */  }
                    }
                },
                Sample("ExampleFigure", route: ("settings-pictures", 2)) {
                    ExampleFigure(
                        caption: "Yesterday", figure: "2 notifications", side: "1 waiting quietly",
                        spoken: "2 notifications from Life, 1 more waiting quietly in Life."
                    ) {
                        LockScreenPicture(notices: [
                            .init(title: "Dentist needs a yes by noon", time: "08:40"),
                            .init(
                                title: "A parcel arrives today", time: "10:40", isShown: false,
                                reason: "Held: “Quiet at dinner”"),
                            .init(title: "Your train leaves 2 hours early", time: "18:20"),
                        ])
                    }
                },
                Sample("ShareBar", route: ("settings-pictures", 3)) {
                    ForEach([1, 0.6, 0], id: \.self) { ShareBar(share: $0) }
                },
                Sample("UsageBar", route: ("settings-pictures", 4)) {
                    UsageBar(left: 0.72, color: Palette.fg)
                    UsageBar(left: 0.62)
                    let ahead = UsagePace(state: .ahead, evenLeft: 0.4)
                    UsageBar(left: 0.12, pace: ahead)
                    UsageFoot(pace: ahead)
                    let under = UsagePace(state: .under, evenLeft: 0.4)
                    UsageBar(left: 0.8, color: Palette.fg, pace: under)
                    UsageFoot(pace: under)
                    UsageBar(left: 0.01)
                    UsageBar(left: nil)
                },
                Sample("PendantPicture", route: ("settings-pictures", 5)) {
                    HStack(alignment: .bottom, spacing: Metrics.Spacing.l) {
                        PendantPicture().frame(height: Metrics.Settings.pendant)
                        HandsetPicture().frame(height: Metrics.Settings.handset)
                        LaptopPicture()
                    }
                },
                Sample("BrokenLinkPicture", route: ("settings-pictures", 6)) {
                    BrokenLinkPicture {
                        LaptopPicture(screen: .memory).frame(width: Metrics.Settings.linkedLaptop)
                    } end: {
                        DrivePicture().frame(height: Metrics.Settings.linkedThing)
                    }
                },
                Sample("SharingPicture", route: ("settings-pictures", 7)) {
                    SharingPicture().frame(height: Metrics.Settings.tilePicture)
                },
                Sample("ProductTile", route: ("settings-pictures", 8)) {
                    ProductTileGrid()
                    ProductTileGrid(isOn: false)
                    ProductTileGrid(isHidden: true)
                },
                Sample("LiveVoiceBar", route: ("settings-pictures", 9)) {
                    ComposerGlass {
                        LiveVoiceBar(
                            speaker: .ai,
                            speaking: .ai,
                            words: "Yes, she did. She can do Tuesday or Thursday.",
                            level: 0.7, isMuted: false, toggleMute: {}, end: {})
                    }
                    LiveVoiceHeroWave(accent: Palette.ai, isAnimating: false)
                        .frame(maxWidth: .infinity, minHeight: LiveVoiceHeroWave.heroHeight)
                        .background(Palette.ai.opacity(0.13), in: .rect(cornerRadius: Metrics.Settings.tileRadius))
                },
            ]
        }
    }

    private struct SelectorSample: View {
        private static let levels = [("asked", "Only what I ask"), ("high", "Urgent only"), ("medium", "Life decides")]
            .map { InterruptionLevel(value: $0, title: $1) }

        @State private var level: InterruptionLevel? = Self.levels[2]
        @State private var custom = "Custom"

        var body: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                ChoiceSelector(
                    label: "When Life can interrupt you", choices: Self.levels.map { ($0, $0.title) },
                    selection: level
                ) { level = $0 }
                if let level { InterruptionExample(level: level) }
                ChoiceSelector(
                    label: "Four choices",
                    choices: ["Only when asked", "Asks first", "Does small tasks", "Custom"].map { ($0, $0) },
                    selection: custom
                ) { custom = $0 }
                ChoiceSelector(
                    label: "Unknown", choices: Self.levels.map { ($0, $0.title) },
                    selection: InterruptionLevel?.none
                ) { _ in /* made up */ }
                .disabled(true)
            }
        }
    }
#endif
