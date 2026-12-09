import LifeConnector
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`, §8.3 "The chat info sheet"), opened from its page's head: its faces and name over its
/// network and who is in it, its network's trouble when it can't send (silence while it can), then everything Life
/// alone keeps about it, under "Only in Life": how a draft ready here notifies, for this chat and, on a 1:1, for its
/// person (Default, On, Quiet, Off), Pin, Mute (until when), Archive, Mark as unread (once its marks are read) and
/// "Show hidden messages". The marks act at once; while Life is out of reach they show at 40%, off, with why in their
/// hint. "Show hidden messages" only redraws the page, so it never goes off.
struct ChatInfoContent: View {
    /// Life's own marks as he sees them now.
    struct Marks: Equatable {
        var isPinned = false
        /// "Until 21:04", "Always"; nil: not muted.
        var mute: String?
        var isArchived = false
        var isUnread = false
        /// This chat's own notify pick; nil: the default (its person's, then its network's).
        var notify: ChatNotify?
    }

    /// A 1:1's person, by name, and his notify pick on them (nil: their network's).
    struct Person: Equatable {
        let name: String
        var notify: ChatNotify?
    }

    let faces: [ChatFace]
    var more = 0
    let name: String
    /// "WhatsApp · 7 people".
    let subline: String
    /// Its networks, newest first: one, or a merged chat's, marked beside its subline.
    let networks: [String]
    /// Why its network can't send ("Telegram is signed out on your Mac"); nil while it can.
    var networkTrouble: String?
    /// Nil: no list he holds has its row, so its marks aren't known here.
    var marks: Marks?
    /// Nil: a group, or no one known.
    var person: Person?
    /// Whether the marks act: off out of reach, `offWhy` saying why.
    var isMarkable = true
    var offWhy = ""
    /// The last mark he tapped here, when Life refused it.
    var failure: String?
    let showsHidden: Bool
    var tap: (ChatMarkTap) -> Void = { _ in }
    /// His notify pick for the person (nil: back to the default).
    var notifyPerson: (ChatNotify?) -> Void = { _ in }
    var showHidden: (Bool) -> Void = { _ in }

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            identity
            if let networkTrouble {
                NoticeBlock(title: networkTrouble, message: "Everything below still works here", mark: .alert)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(Motion.appears)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                RowGroup(label: "Only in Life", surface: .sheet) {
                    if let marks { markRows(marks) }
                    Row(title: "Show hidden messages", detail: "What you deleted for yourself, dimmed in place") {
                        RowSwitch(title: "Show hidden messages", isOn: showsHidden, set: showHidden)
                    }
                }
                if let failure {
                    Text(failure).font(.line).foregroundStyle(Palette.flag).padding(.horizontal, Metrics.Spacing.l)
                        .transition(Motion.appears)
                }
            }
        }
        .motion(Motion.standard, value: marks)
        .motion(Motion.standard, value: person)
        .motion(Motion.standard, value: failure)
        .sensoryFeedback(.selection, trigger: marks)
    }

    private var identity: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if faces.count > 1 {
                StackedFaces(faces: faces, size: Metrics.Chat.rowFace, more: more)
            } else {
                Face(name: faces.first?.name ?? name, pictureID: faces.first?.pictureID, size: Metrics.profileFace)
            }
            Text(name).font(.profileName).foregroundStyle(Palette.fg).multilineTextAlignment(.center)
                .padding(.top, Metrics.Spacing.xs)
            HStack(spacing: Metrics.Spacing.xs) {
                ForEach(networks, id: \.self) { NetworkMark(network: $0) }
                Text(subline).font(.line).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func markRows(_ marks: Marks) -> some View {
        Group {
            Row(title: "Notifications for this chat", detail: "When a draft is ready") {
                RowMenu(
                    title: "Notifications for this chat", choices: Self.notifyChoices, selection: marks.notify,
                    set: { tap(.notify($0)) })
            }
            if let person {
                Row(title: "Notifications for \(person.name)", detail: "In every chat with them") {
                    RowMenu(
                        title: "Notifications for \(person.name)", choices: Self.notifyChoices,
                        selection: person.notify, set: notifyPerson)
                }
            }
            Row(title: "Pin") {
                RowSwitch(title: "Pin", isOn: marks.isPinned) { tap($0 ? .pin : .unpin) }
            }
            Row(title: "Mute") {
                Menu {
                    ForEach(ChatMarkTap.Mute.allCases, id: \.self) { mute in
                        Button(Self.words(of: mute)) { tap(.mute(mute)) }
                    }
                    if marks.mute != nil { Button("Unmute") { tap(.unmute) } }
                } label: {
                    RowValue(text: marks.mute ?? "Off")
                }
                .accessibilityLabel("Mute")
                .accessibilityValue(marks.mute ?? "Off")
            }
            Row(title: "Archive") {
                RowSwitch(title: "Archive", isOn: marks.isArchived) { tap($0 ? .archive : .unarchive) }
            }
            Row(title: "Mark as unread") {
                RowSwitch(title: "Mark as unread", isOn: marks.isUnread) { tap($0 ? .unread : .read) }
            }
        }
        .disabled(!isMarkable)
        .opacity(isMarkable ? 1 : Metrics.Opacity.faded)
        .accessibilityHint(isMarkable ? "" : offWhy)
    }

    /// A notify pick's choices: Default (what it follows), then each level.
    private static let notifyChoices: [(choice: ChatNotify?, name: String)] =
        [(nil, "Default")] + ChatNotify.levels.map { ($0, $0.title) }

    private static func words(of mute: ChatMarkTap.Mute) -> String {
        switch mute {
        case .hour: "For 1 hour"
        case .eightHours: "For 8 hours"
        case .week: "For 1 week"
        case .always: "Always"
        }
    }
}
