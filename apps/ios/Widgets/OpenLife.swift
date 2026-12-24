import SwiftUI
import WidgetKit

/// The Lock Screen's bottom buttons, Control Center and the Action button: one tap opens Life.
struct OpenLifeControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "OpenLifeControl") {
            ControlWidgetButton(action: OpenLifeIntent()) {
                Label {
                    Text(GlanceCopy.openLife)
                } icon: {
                    Image(.lifeMark)
                }
            }
        }
        .displayName(LocalizedStringResource(stringLiteral: GlanceCopy.openLife))
        .description("Opens Life.")
    }
}

/// The same places: one tap opens Life already listening.
struct TalkToLifeControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "TalkToLifeControl") {
            ControlWidgetButton(action: TalkToLifeIntent()) {
                Label(GlanceCopy.talkToLife, systemImage: "mic.fill")
            }
        }
        .displayName(LocalizedStringResource(stringLiteral: GlanceCopy.talkToLife))
        .description("Opens Life and starts listening.")
    }
}

/// Open Life under the Lock Screen's clock. It never changes; iOS opens the app on a widget's tap.
struct OpenLifeWidget: Widget {
    private static let mark: CGFloat = 26

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "OpenLifeWidget", provider: Provider()) { _ in
            ZStack {
                AccessoryWidgetBackground()
                Image("life.mark").font(.system(size: Self.mark)).widgetAccentable()
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(GlanceCopy.openLife)
            .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName(GlanceCopy.openLife)
        .description("Opens Life.")
        .supportedFamilies([.accessoryCircular])
    }

    nonisolated struct Entry: TimelineEntry { let date: Date }

    nonisolated struct Provider: TimelineProvider {
        func placeholder(in _: Context) -> Entry { Entry(date: .now) }
        func getSnapshot(in _: Context, completion: @escaping (Entry) -> Void) { completion(Entry(date: .now)) }
        func getTimeline(in _: Context, completion: @escaping (Timeline<Entry>) -> Void) {
            completion(Timeline(entries: [Entry(date: .now)], policy: .never))
        }
    }
}

#if DEBUG
    #Preview("Lock Screen", as: .accessoryCircular) {
        OpenLifeWidget()
    } timeline: {
        OpenLifeWidget.Entry(date: .now)
    }
#endif
