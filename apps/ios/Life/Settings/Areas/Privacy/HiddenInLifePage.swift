import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Settings → Privacy → Hidden: manage hidden people, chats, and matters, or temporarily show them in Life.
/// No hidden names or counts appear on the parent Privacy screen; everything lives inside this page alone.
struct HiddenInLifePage: View {
    @Environment(HiddenContentController.self) private var hiddenContent
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(title: "Hidden", ask: .privacy) {
            LastKnownLine()
            SettingsSwitchLine(
                title: "Show hidden for now",
                detail: "Turns off when you leave Life. Alerts stay off.",
                isOn: hiddenContent.showsHiddenInLife
            ) { show in
                setShowsHiddenInLife(show)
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
                                let token = hiddenContent.beginView()
                                door.openHiddenPerson(ref: person.ref, name: person.name, zoom: .from($0)) {
                                    hiddenContent.endView(token, door: door)
                                }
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
                                    let token = hiddenContent.beginView()
                                    door.openHiddenChat(ref: chatRef, name: chat.name, zoom: .from($0)) {
                                        hiddenContent.endView(token, door: door)
                                    }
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
                                let token = hiddenContent.beginView()
                                door.openHiddenMatter(
                                    id: matter.id, name: matter.name, pairing: cards.pairing, zoom: .from($0)
                                ) {
                                    hiddenContent.endView(token, door: door)
                                }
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
        .task { await settingsActions.refreshSettings() }
    }

    private func setShowsHiddenInLife(_ show: Bool) {
        Task { await hiddenContent.setShowsHidden(show) }
    }

    private func hiddenRow(
        title: String, detail: String?, target: HiddenInLifeTarget?, open: @escaping (String) -> Void
    ) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            SettingsRowButton(title: title, detail: detail, zooming: open)
            if let target {
                GlassKey(title: "Show", isDisabled: reachability.isOutOfReach) {
                    Task { _ = await hiddenContent.show(target) }
                }
                .accessibilityLabel("Show \(title) in Life")
            }
        }
        .padding(.vertical, Metrics.Spacing.xs)
    }

    private func chatDetail(_ chat: SettingsView.HiddenInLife.Chat) -> String? {
        let network = NetworkName.name(chat.source)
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
