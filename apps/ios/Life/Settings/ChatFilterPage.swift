import LifeMessaging
import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// One chat filter (Settings’ Chat filters): its words, whether it is on, the chats it keeps out now,
/// each with why and "Keep in my list", and Remove. With no id, the page that adds one.
struct ChatFilterPage: View {
    /// The filter's id; nil: a new one.
    let id: String?

    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    @State private var isFilled = false
    @FocusState private var focused: Bool

    private var list: ChatListStore { messaging.list }
    private var filter: ListedChatFilter? { id.flatMap { id in list.read.value?.filters.first { $0.id == id } } }
    private var key: ChatMarkKey { .filter(id) }
    private var typed: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var isBusy: Bool { list.markRuns[key]?.isRunning == true }

    var body: some View {
        SettingsScroll {
            MessagingOutOfReach()
            if let filter {
                wordsCard(filter)
                ChatFilterCaught(filter: filter, isOn: list.isOn(filter))
                QuietChip("Remove filter") { confirmRemoval(filter) }
                    .disabled(reachability.isOutOfReach || isBusy)
                    .accessibilityIdentifier(AID.chatFilterRemove)
            } else if id == nil {
                wordsCard(nil)
            } else if list.read.value != nil {
                SettingsNote(text: "This filter was removed.")
            }
        }
        .navigationTitle(id == nil ? ChatFilterWords.add : "Filter")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if list.read.value == nil { await list.refresh() }
        }
        .onChange(of: filter?.words, initial: true) { _, now in
            // Filled once: a read landing while he types never replaces his words.
            guard !isFilled, let now else { return }
            (words, isFilled) = (now, true)
        }
        .onAppear { if id == nil { focused = true } }
    }

    private func wordsCard(_ filter: ListedChatFilter?) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            SettingsBlock {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    DictationField(
                        prompt: "What to keep out of my list", text: $words, axis: .vertical, focused: $focused,
                        recoveryTarget: "chat-filter:\(id ?? "new")"
                    )
                    .font(.body15).foregroundStyle(Palette.fg)
                    .accessibilityIdentifier(AID.chatFilterWords)
                    if filter == nil || typed != filter?.words {
                        QuietChip(GlanceCopy.save, isBusy: isBusy, isPrimary: true) { save() }
                            .disabled(typed.isEmpty || isBusy)
                            .accessibilityIdentifier(AID.chatFilterSave)
                    }
                    if let refusal = list.refusal(key) { TapLine(state: .refused(refusal)) }
                }
                .padding(.vertical, Metrics.Spacing.m)
                .frame(maxWidth: .infinity, alignment: .leading)
                if let filter {
                    SettingSwitchRow(
                        title: "Use this filter", isOn: list.isOn(filter), isTicked: list.isSaved(key)
                    ) { isOn in
                        Task { await list.changeFilter(.turn(id: filter.id, on: isOn)) }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier(AID.chatFilterOn)
                }
            }
            .disabled(reachability.isOutOfReach)
            SettingsNote(
                text: filter == nil
                    ? "Say it your way, like “Football groups” or “Delivery updates”." : "Tap the words to change them."
            )
            .padding(.horizontal, Metrics.Spacing.l)
        }
    }

    private func save() {
        focused = false
        Task {
            guard let id else {
                if await list.changeFilter(.add(words: typed)) { dismiss() }
                return
            }
            await list.changeFilter(.reword(id: id, words: typed))
        }
    }

    private func confirmRemoval(_ filter: ListedChatFilter) {
        door.open(
            .confirm(
                .init(
                    title: "Remove this filter?", message: "The chats it keeps out come back to your list.",
                    action: GlanceCopy.remove, isDestructive: true
                ) {
                    Task { if await list.changeFilter(.remove(id: filter.id)) { dismiss() } }
                }), zoom: .system)
    }
}

/// The chats one filter keeps out of his list now, newest first, each with why and "Keep in my list".
private struct ChatFilterCaught: View {
    let filter: ListedChatFilter
    let isOn: Bool

    @Environment(LifeReachability.self) private var reachability
    @Environment(MessagingStore.self) private var messaging

    private var caught: ChatListStore { messaging.caught(by: filter.id) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if isOn {
                Caps("Caught by this filter").padding(.horizontal, Metrics.Spacing.l).accessibilityAddTraits(.isHeader)
                if !caught.rows.isEmpty {
                    SettingsBlock {
                        ForEach(caught.rows, id: \.target) { row in
                            chat(row).task { await caught.appeared(row) }
                        }
                    }
                    .disabled(reachability.isOutOfReach)
                    note("Chats you keep stay in your list, whatever your filters say. The others wait in Archived.")
                } else if caught.read.value != nil {
                    note(filter.toRead > 0 ? "Nothing yet." : "No chats match right now.")
                } else if case .failed(let why) = caught.read.phase {
                    note("Life couldn’t read these chats: \(why)")
                } else if !reachability.isOutOfReach {
                    Spinner().frame(maxWidth: .infinity).padding(.vertical, Metrics.Spacing.l)
                }
                if filter.toRead > 0 { note("Still checking \(ChatFilterWords.chats(filter.toRead)).") }
            } else {
                note("Off. It keeps nothing out of your list.")
            }
        }
        .motion(Motion.standard, value: caught.rows.map(\.target))
        // Read again as the filter's words, switch or catch change.
        .task(id: filter) { if isOn { await caught.refresh(isAfterChange: true) } }
    }

    private func note(_ text: String) -> some View {
        SettingsNote(text: text).padding(.horizontal, Metrics.Spacing.l)
    }

    private func chat(_ row: ChatRow) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                ProductTile(product: KnownProduct(id: row.source), name: row.source)
                Text(row.name).font(.rowTitle).foregroundStyle(Palette.fg)
            }
            if let why = row.caught.first(where: { $0.filter == filter.id })?.why {
                Text(why).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            QuietChip("Keep in my list", isBusy: caught.markRuns[.row(row.target)]?.isRunning == true) {
                Task { await messaging.keepInList(row, from: filter.id) }
            }
            .accessibilityLabel("Keep \(row.name) in my list")
            .accessibilityIdentifier(AID.chatFilterKeep)
            if let refusal = caught.refusal(.row(row.target)) { TapLine(state: .refused(refusal)) }
        }
        .padding(.vertical, Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// How a filter's row and page say its numbers.
enum ChatFilterWords {
    /// The row that adds one, and its page.
    static let add = "Add a filter"

    static func chats(_ count: Int) -> String { count == 1 ? "1 chat" : "\(count) chats" }

    /// What a filter does now, on its card.
    static func now(_ filter: ListedChatFilter, isOn: Bool) -> String {
        if !isOn { return "Off, so they are in your list" }
        if filter.caught > 0 { return "\(chats(filter.caught)) kept out" }
        return filter.toRead > 0 ? "Checking \(chats(filter.toRead))" : "No chats match right now"
    }
}

extension ChatListStore {
    /// Why Life refused his newest write under `key`, while it shows.
    func refusal(_ key: ChatMarkKey) -> String? {
        if case .failed(let failure, _) = markRuns[key] { return Self.notSaved(failure) }
        return nil
    }
}
