import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// The one row of filters over the chat list: how it groups chats, All, then each network's mark alone (its name and
/// unread count are VoiceOver's; a long press names it).
struct PlatformFilterBar: View {
    /// Each network the list reads, in Life's order (`networkReach`), with its unread count.
    let networks: [(network: String, unread: Int)]
    @Binding var selection: Set<String>
    let rows: ChatRowsToggle
    /// Out of reach: the grouping is Life's to change.
    var isGroupingOff = false
    @AccessibilityFocusState private var focused: String?

    private static let all = "all"
    private static let grouping = "grouping"

    var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                GlassEffectContainer(spacing: Metrics.Spacing.zero) {
                    HStack(spacing: Metrics.Spacing.s) {
                        rows.disabled(isGroupingOff).id(Self.grouping)
                        chip(Self.all, isOn: selection.isEmpty) {
                            Text("All").font(.lineStrong).lineLimit(1).minimumScaleFactor(0.5).padding(
                                .horizontal, Metrics.Spacing.xs)
                        } tap: {
                            selection = []
                        }
                        ForEach(networks, id: \.network) { item in
                            let name = NetworkName.name(item.network)
                            chip(item.network, isOn: selection.contains(item.network)) {
                                NetworkMark(network: item.network, size: Metrics.filterMark)
                            } tap: {
                                if selection.contains(item.network) {
                                    selection.remove(item.network)
                                } else {
                                    selection.insert(item.network)
                                }
                            }
                            .accessibilityLabel(name)
                            .accessibilityValue(item.unread > 0 ? "\(item.unread) unread" : "")
                            .contextMenu {
                                Button("Only \(name)") { selection = [item.network] }
                            } preview: {
                                // The pressed pill alone, never the whole row.
                                NetworkMark(network: item.network, size: Metrics.filterMark)
                                    .frame(width: Metrics.filter, height: Metrics.filter)
                                    .background(Palette.tint).background(Palette.bg)
                            }
                            .accessibilityAction(named: "Only \(name)") { selection = [item.network] }
                        }
                    }
                }
            }
            .contentMargins(.horizontal, Metrics.Spacing.l, for: .scrollContent)
            .scrollIndicators(.hidden)
            // The glass swells past the row under his finger.
            .scrollClipDisabled()
            .onChange(of: focused) { _, network in
                guard let network else { return }
                Motion.animate(Motion.standard) { reader.scrollTo(network, anchor: .center) }
            }
            .onChange(of: selection) { scrollToPick(reader) }
            .onChange(of: networks.map(\.network)) { scrollToPick(reader) }
        }
        .motion(Motion.standard, value: selection)
    }

    /// The row back at its start when nothing is picked; else the first pill picked, in the row's order, only as far as
    /// it is clipped (no anchor: the least scroll), so a row that fits from All never moves.
    private func scrollToPick(_ reader: ScrollViewProxy) {
        let first = networks.first { selection.contains($0.network) }?.network
        Motion.animate(Motion.standard) {
            if let first { reader.scrollTo(first) } else { reader.scrollTo(Self.grouping, anchor: .leading) }
        }
    }

    private func chip(
        _ id: String, isOn: Bool, @ViewBuilder _ label: () -> some View, tap: @escaping () -> Void
    ) -> some View {
        Button(action: tap) {
            label()
                .foregroundStyle(isOn ? Palette.on : Palette.fg)
                .frame(width: Metrics.filter, height: Metrics.filter)
                .glassEffect(isOn ? .regular.tint(Palette.fg).interactive() : .regular.interactive(), in: .circle)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .id(id)
        .accessibilityFocused($focused, equals: id)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
