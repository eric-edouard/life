import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// The list's filter (§10.2): All, then each network with its unread count, in one row of quiet pills running to the
/// screen's edges; the chosen ones inverted (`on` on `fg`). A tap keeps one network on or off; a long press on a pill
/// (lifting that pill alone), or the accessibility action, offers "Only <network>". An empty selection is All. Whenever
/// the pick or the pills change, the row scrolls just enough to show the first one picked (or back to All), so what is
/// on always shows and a row that fits never moves; a pill VoiceOver reaches scrolls to the middle, whole before it is pressed. The count is unread
/// messages in chats neither muted nor archived.
struct PlatformFilterBar: View {
    /// Each network the list reads, in Life's order (`networkReach`), with its unread count.
    let networks: [(network: String, unread: Int)]
    @Binding var selection: Set<String>
    @AccessibilityFocusState private var focused: String?

    private static let all = "all"

    var body: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack(spacing: Metrics.Spacing.s) {
                    chip(Self.all, isOn: selection.isEmpty) {
                        Text("All").font(.lineStrong)
                    } tap: {
                        selection = []
                    }
                    ForEach(networks, id: \.network) { item in
                        let name = NetworkName.name(item.network)
                        chip(item.network, isOn: selection.contains(item.network)) {
                            pill(item)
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
                            HStack(spacing: Metrics.Spacing.xs) { pill(item) }
                                .foregroundStyle(Palette.fg)
                                .padding(.horizontal, Metrics.Spacing.m)
                                .frame(minHeight: Metrics.chip)
                                .background(Palette.tint).background(Palette.bg)
                        }
                        .accessibilityAction(named: "Only \(name)") { selection = [item.network] }
                    }
                }
            }
            .contentMargins(.horizontal, Metrics.Spacing.l, for: .scrollContent)
            .scrollIndicators(.hidden)
            .onChange(of: focused) { _, network in
                guard let network else { return }
                Motion.animate(Motion.standard) { reader.scrollTo(network, anchor: .center) }
            }
            .onChange(of: selection) { scrollToPick(reader) }
            .onChange(of: networks.map(\.network)) { scrollToPick(reader) }
        }
        .motion(Motion.standard, value: selection)
    }

    /// All back at the leading edge when nothing is picked; else the first pill picked, in the row's order, only as far as
    /// it is clipped (no anchor: the least scroll), so a row that fits from All never moves.
    private func scrollToPick(_ reader: ScrollViewProxy) {
        let first = networks.first { selection.contains($0.network) }?.network
        Motion.animate(Motion.standard) {
            if let first { reader.scrollTo(first) } else { reader.scrollTo(Self.all, anchor: .leading) }
        }
    }

    @ViewBuilder private func pill(_ item: (network: String, unread: Int)) -> some View {
        NetworkMark(network: item.network)
        Text(NetworkName.name(item.network)).font(.lineStrong)
        if item.unread > 0 { Text("\(item.unread)").font(.meta).monospacedDigit() }
    }

    private func chip(
        _ id: String, isOn: Bool, @ViewBuilder _ label: () -> some View, tap: @escaping () -> Void
    ) -> some View {
        Button(action: tap) {
            HStack(spacing: Metrics.Spacing.xs) { label() }
                .foregroundStyle(isOn ? Palette.on : Palette.fg)
                .padding(.horizontal, Metrics.Spacing.m)
                .frame(minHeight: Metrics.chip)
                .pillFill(isOn ? Palette.fg : Palette.tint)
                .frame(minHeight: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .id(id)
        .accessibilityFocused($focused, equals: id)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
