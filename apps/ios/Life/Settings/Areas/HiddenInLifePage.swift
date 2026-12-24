import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Settings → Privacy → Hidden: manage hidden people, chats, and matters, or temporarily show them in Life.
/// No hidden names or counts appear on the parent Privacy screen; everything lives inside this page alone.
struct HiddenInLifePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "Hidden", ask: .privacy) {
            LastKnownLine()
            SettingsSwitchLine(
                title: "Show hidden for now",
                detail: "Turns off when you leave Life. Alerts stay off.",
                isOn: life.showsHiddenInLife
            ) { show in
                Task { await life.setShowsHiddenInLife(show) }
            }
            if let view = settingsRead.value {
                let hidden = view.hiddenInLife ?? .init()
                if hidden.isEmpty {
                    SettingsAside(
                        text: "Nothing hidden. Hide a person, chat, or matter from its menu to keep it out of sight.")
                } else {
                    if !hidden.people.isEmpty {
                        SettingsGroupTitle(title: "People")
                        ForEach(hidden.people) { person in
                            hiddenRow(
                                title: person.name,
                                detail: waitingDetail(person.waitingCount),
                                target: .person(ref: person.ref, name: person.name)
                            ) {
                                door.openHiddenPerson(ref: person.ref, name: person.name)
                            }
                        }
                    }
                    if !hidden.chats.isEmpty {
                        SettingsGroupTitle(title: "Chats")
                        ForEach(hidden.chats) { chat in
                            hiddenRow(
                                title: chat.name,
                                detail: chatDetail(chat),
                                target: ChatRef(chat.ref).map { .chat(ref: $0, name: chat.name) }
                            ) {
                                if let chatRef = ChatRef(chat.ref) {
                                    door.openHiddenChat(ref: chatRef, name: chat.name)
                                }
                            }
                        }
                    }
                    if !hidden.matters.isEmpty {
                        SettingsGroupTitle(title: "Matters")
                        ForEach(hidden.matters) { matter in
                            hiddenRow(
                                title: matter.name,
                                detail: waitingDetail(matter.waitingCount),
                                target: .matter(id: matter.id, name: matter.name)
                            ) {
                                door.openHiddenMatter(id: matter.id, name: matter.name, pairing: cards.pairing)
                            }
                        }
                    }
                }
            } else {
                ReadWait(state: settingsRead[""])
            }
            SettingsAside(
                text:
                    "Hidden people, chats, and matters stay out of lists, search, widgets, and alerts. Life still keeps your data and answers direct questions."
            )
        }
        .task { await life.refreshSettings() }
    }

    private func hiddenRow(
        title: String, detail: String?, target: HiddenInLifeTarget?, open: @escaping () -> Void
    ) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Button(action: open) {
                SettingsRowWords(title: title, detail: detail, isFlagged: false)
                    .frame(maxWidth: .infinity, minHeight: Metrics.Settings.row, alignment: .leading)
                    .contentShape(.rect)
            }
            .buttonStyle(SpringPressStyle(pressedScale: 0.98))
            if let target {
                GlassKey(title: "Show", isDisabled: life.isOutOfReach) {
                    Task { _ = await life.showInLife(target) }
                }
                .accessibilityLabel("Show \(title) in Life")
            }
        }
        .padding(.vertical, Metrics.Spacing.xs)
    }

    private func chatDetail(_ chat: SettingsView.HiddenInLife.Chat) -> String? {
        let network = chat.source.map(NetworkName.name)
        let waiting = waitingDetail(chat.waitingCount)
        let parts = [network, waiting].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func waitingDetail(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count == 1 ? "1 item waiting" : "\(count) items waiting"
    }
}

#if DEBUG
    #Preview("Hidden, empty") { PrivacyPreview { HiddenInLifePage() } }
#endif
