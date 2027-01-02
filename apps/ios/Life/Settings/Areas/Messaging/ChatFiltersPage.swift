import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The chats he keeps out of his list, one filter each, in his words.
struct ChatFiltersPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    private var list: ChatListStore { messaging.list }

    var body: some View {
        let isEmpty = list.read.value?.filters.isEmpty == true
        SettingsPageScaffold(
            title: "Chat filters", question: isEmpty ? nil : "Which chats stay out of your list?", ask: .home
        ) {
            MessagingOutOfReach()
            if let filters = list.read.value?.filters {
                ChatFilterRows(
                    filters: filters.map { ($0, list.isOn($0)) },
                    names: Dictionary(
                        filters.map { ($0.id, messaging.caught(by: $0.id).rows.prefix(3).map(\.name)) },
                        uniquingKeysWith: { first, _ in first }),
                    isOutOfReach: reachability.isOutOfReach
                ) { door.openSettings(.chatFilter(id: $0), zoom: .system) }
                .task(id: filters) {
                    for filter in filters where filter.on && filter.caught > 0 {
                        await messaging.caught(by: filter.id).refresh()
                    }
                }
            } else if !reachability.isOutOfReach {
                ReadWait(state: list.read)
            }
        }
        .task { await list.refresh() }
    }
}

private struct ChatFilterRows: View {
    let filters: [(filter: ListedChatFilter, isOn: Bool)]
    /// The chats each keeps out, by its id: a few names, absent until read.
    var names: [String: [String]] = [:]
    var isOutOfReach = false
    /// Nil opens a new one.
    let open: (String?) -> Void

    var body: some View {
        if filters.isEmpty {
            SetupStage(
                title: "A shorter list",
                lead:
                    "Say which chats you don’t want to see. Life finds them and moves them to Archived, in Life only.",
                button: ChatFilterWords.add, canAct: !isOutOfReach, id: AID.chatFilter(nil), act: { open(nil) }
            ) {
                ShorterListPicture()
            } extra: {
                EmptyView()
            }
        } else {
            VStack(spacing: Metrics.Spacing.row) {
                ForEach(filters, id: \.filter.id) { item in
                    ChatFilterCard(filter: item.filter, isOn: item.isOn, names: names[item.filter.id]) {
                        open(item.filter.id)
                    }
                }
                Button(ChatFilterWords.add) { open(nil) }.buttonStyle(.pill(.quiet)).disabled(isOutOfReach)
                    .accessibilityIdentifier(AID.chatFilter(nil))
            }
            SettingsAside(text: "They move to Archived in Life only. The app itself stays as it is.")
        }
    }
}

/// One filter: the chats it keeps out, struck through, its words, and how many.
private struct ChatFilterCard: View {
    let filter: ListedChatFilter
    let isOn: Bool
    let names: [String]?
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                FlowLayout(spacing: Metrics.Spacing.xs) {
                    ForEach(Array(chips.enumerated()), id: \.offset) { _, name in
                        Text(name).font(.line).strikethrough(isOn && names?.isEmpty == false)
                            .foregroundStyle(Palette.muted)
                            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.xs)
                            .background(Palette.tint, in: .capsule)
                    }
                }
                .opacity(isOn ? 1 : Metrics.Opacity.dim)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(filter.words).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(ChatFilterWords.now(filter, isOn: isOn)).font(.line).foregroundStyle(Palette.muted)
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.chatFilter(filter.id))
    }

    /// Up to three chats it keeps out; one word while there is none, or while Life reads them.
    private var chips: [String] {
        if filter.caught == 0 || !isOn { return names?.isEmpty == false ? names ?? [] : ["Nothing yet"] }
        return names.flatMap { $0.isEmpty ? nil : $0 } ?? ["Names not read yet"]
    }
}

/// Three chats, the middle one leaving the list.
private struct ShorterListPicture: View {
    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            ForEach(0..<3, id: \.self) { index in
                HStack(spacing: Metrics.Spacing.m) {
                    Circle().fill(Palette.tint).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Capsule().fill(Palette.tint).frame(
                            width: Metrics.Settings.listedName, height: Metrics.Settings.listedLine)
                        Capsule().fill(Palette.tint).frame(
                            width: Metrics.Settings.listedWords, height: Metrics.Settings.listedLine
                        ).opacity(Metrics.Opacity.dim)
                    }
                }
                .opacity(index == 1 ? 0.28 : 1)
                .offset(x: index == 1 ? 34 : 0)
            }
        }
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview("Chat filters: some, off, long") {
        let filters: [ListedChatFilter] = CatalogView.fixture(
            #"[{"id":"a","on":true,"words":"Football groups","caught":2,"toRead":0},{"id":"b","on":false,"words":"Delivery updates","caught":4,"toRead":0},{"id":"c","on":true,"words":"Any group where people only send good morning pictures and nobody asks me anything","caught":0,"toRead":12}]"#
        )
        ScrollView {
            ChatFilterRows(
                filters: filters.map { ($0, $0.on) }, names: ["a": ["Sunday league", "Match tickets"]]
            ) { _ in /* made up */ }
            .padding(Metrics.gutter)
        }
        .background(Palette.bg)
    }
    #Preview("Chat filters: none") {
        ChatFilterRows(filters: []) { _ in /* made up */ }.padding(Metrics.gutter).background(Palette.bg)
    }
    #Preview("Chat filters: none, dark, largest text") {
        ScrollView { ChatFilterRows(filters: []) { _ in /* made up */ }.padding(Metrics.gutter) }
            .background(Palette.bg).preferredColorScheme(.dark).dynamicTypeSize(.accessibility5)
    }
#endif
