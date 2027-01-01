import LifeWire
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`, §8.3 "The chat info sheet"), opened from its page's head: its face and name over its
/// network and who is in it, its network's trouble when it can't send (silence while it can), then everything Life
/// alone keeps about it, under PhoneCopy.onlyInLife: how a draft ready here notifies, for this chat and, on a 1:1, for its
/// person (Default with what it comes to, On, Quiet, Off), Pin, Mute (until when) and Archive as their state, Mark as
/// unread (or read) as a tap, and "Show hidden messages". The marks act at once; while Life is out of reach they show
/// off, faded as one so a chosen value or an on switch still reads as set, with why in their hint. "Show hidden
/// messages" only redraws the page, so it never goes off: it stands apart, under the marks.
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

    /// A read-only group member shown in the group info page; tapping one with a `ref` pushes their Life profile.
    struct Member: Identifiable, Equatable {
        let id: String
        let name: String
        let ref: String?
        let partyKind: Party.Kind?
        let picture: Party.Picture?
    }

    /// A 1:1's person, by name, and his notify pick on them (nil: their network's).
    struct Person: Equatable {
        let name: String
        var notify: ChatNotify?
    }

    /// The row whose newest write Life refused, and why ("Not saved: …"), shown under that row's own words.
    struct Failure: Equatable {
        enum Row: Equatable { case notify, person, pin, mute, archive, unread }
        let row: Row
        let text: String
    }

    let avatar: ChatFace
    private var name: String { avatar.name }
    /// "WhatsApp · 7 people".
    let subline: String
    /// Its networks, newest first: one, or a merged chat's, marked beside its subline.
    let networks: [String]
    var open: ChatOpen?
    var networkNotices: [ChatNetworkNotice] = []
    /// Read-only list of members on a group chat; empty on 1:1 chats.
    var members: [Member] = []
    var openMember: ((Member, String?) -> Void)? = nil
    var surface = Surface.page
    var receiptNote: String?
    /// Nil: no list he holds has its row, so its marks aren't known here.
    var marks: Marks?
    var notifyDetail = "Messages and drafts"
    /// Nil: a group, or no one known.
    var person: Person?
    /// What "Default" comes to: the chat's (its person's, else its network's level) and the person's (the network's).
    var chatDefault = ChatNotify.on
    var personDefault = ChatNotify.on
    /// Whether the marks act: off out of reach, `offWhy` saying why.
    var isMarkable = true
    var offWhy = ""
    /// The last mark he tapped here, when Life refused it.
    var failure: Failure?
    var isHiddenInLife = false
    var isPersonHiddenInLife = false
    let showsHidden: Bool
    var tap: (ChatMarkTap) -> Void = { _ in }
    /// His notify pick for the person (nil: back to the default).
    var notifyPerson: (ChatNotify?) -> Void = { _ in }
    /// What its notifications sound like, and the way to its sounds. Nil: Life hasn’t said, or there is no one to set it for.
    var sound: (title: String, words: String, open: (String) -> Void)?
    var hideChat: ((Bool) -> Void)?
    var hidePerson: ((Bool) -> Void)?
    var showHidden: (Bool) -> Void = { _ in }
    @State private var zoomScope = UUID()

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            identity
            if let open { ChatOpenLink(open: open) }
            if isMarkable {
                ForEach(networkNotices, id: \.source) { notice in
                    notice
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .transition(Motion.appears)
                }
            }
            if !members.isEmpty {
                RowGroup(label: "Members", surface: surface) {
                    ForEach(members) { member in
                        memberRow(member)
                    }
                }
            }
            RowGroup(label: receiptNote == nil ? PhoneCopy.onlyInLife : "Chat settings", surface: surface) {
                if let marks { markRows(marks) }
            }
            // His view of this page, not a mark: it works out of reach, so it stands apart from the marks.
            RowGroup(surface: surface) {
                Row(title: PhoneCopy.showHiddenMessages, detail: PhoneCopy.showHiddenDetail) {
                    RowSwitch(title: PhoneCopy.showHiddenMessages, isOn: showsHidden, set: showHidden)
                }
            }
        }
        .motion(Motion.standard, value: marks)
        .motion(Motion.standard, value: person)
        .motion(Motion.standard, value: failure)
        .haptic(.selection, trigger: marks)
    }

    @ViewBuilder private func memberRow(_ member: Member) -> some View {
        let rowBody = HStack(spacing: Metrics.Spacing.m) {
            ChatFace(
                name: member.name,
                kind: member.partyKind,
                picture: member.picture.map { .one($0.id) }
            )
            .drawn(size: Metrics.ratingMark)
            Text(member.name)
                .font(.line)
                .foregroundStyle(Palette.fg)
                .lineLimit(1)
            Spacer(minLength: Metrics.Spacing.zero)
            if member.ref != nil {
                RowValue()
            }
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .frame(minHeight: Metrics.tapTarget)
        .contentShape(.rect)

        if member.ref != nil, let openMember {
            let source = zoomID(zoomScope, "member-\(member.id)")
            Button {
                openMember(member, source)
            } label: {
                rowBody
            }
            .buttonStyle(.plain)
            .pageZoomSource(source)
        } else {
            rowBody
        }
    }

    private var identity: some View {
        VStack(spacing: Metrics.Spacing.s) {
            avatar.drawn(size: Metrics.profileFace)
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
            Row(title: "Notifications for this chat", detail: notifyDetail, state: state(.notify)) {
                RowMenu(
                    title: "Notifications for this chat", choices: Self.notifyChoices(chatDefault),
                    selection: marks.notify
                ) { tap(.notify($0)) }
            }
            if let person {
                // The first name: the sheet's title says the whole one, and one line keeps the value beside it.
                let name = person.name.split(separator: " ").first.map(String.init) ?? person.name
                Row(title: "Notifications for \(name)", detail: "In every chat with \(name)", state: state(.person)) {
                    RowMenu(
                        title: "Notifications for \(person.name)", choices: Self.notifyChoices(personDefault),
                        selection: person.notify, set: notifyPerson)
                }
            }
            if let sound {
                let source = zoomID(zoomScope, "sound")
                Button {
                    sound.open(source)
                } label: {
                    Row(title: sound.title, detail: sound.words) { RowValue() }
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .pageZoomSource(source)
            }
            Row(title: PhoneCopy.pin, state: state(.pin)) {
                RowSwitch(title: PhoneCopy.pin, isOn: marks.isPinned) { tap($0 ? .pin : .unpin) }
            }
            // Not "Notifications Off" (drafts still made, no alert): a muted chat gets no reply drafts and its unread
            // leaves Messaging's count (`chat-list.ts`).
            Row(
                title: PhoneCopy.mute, detail: "No notifications or reply drafts, unread not counted",
                state: state(.mute)
            ) {
                Menu {
                    ForEach(ChatMarkTap.Mute.allCases, id: \.self) { mute in
                        Button(PhoneCopy.mute(mute)) { tap(.mute(mute)) }
                    }
                    if marks.mute != nil { Button(PhoneCopy.unmute) { tap(.unmute) } }
                } label: {
                    RowValue(text: marks.mute ?? GlanceCopy.off)
                }
                .accessibilityLabel(PhoneCopy.mute)
                .accessibilityValue(marks.mute ?? GlanceCopy.off)
            }
            Row(title: PhoneCopy.archive, state: state(.archive)) {
                RowSwitch(title: PhoneCopy.archive, isOn: marks.isArchived) { tap($0 ? .archive : .unarchive) }
            }
            if let hideChat {
                Row(title: PhoneCopy.hideInLife, detail: "Keep this chat out of lists, search, and alerts") {
                    RowSwitch(title: PhoneCopy.hideInLife, isOn: isHiddenInLife, set: hideChat)
                }
            }
            if let person, let hidePerson {
                let firstName = person.name.split(separator: " ").first.map(String.init) ?? person.name
                Row(
                    title: "Hide \(firstName) in Life",
                    detail: "Keep direct chats with \(firstName) out of sight"
                ) {
                    RowSwitch(title: "Hide \(person.name) in Life", isOn: isPersonHiddenInLife, set: hidePerson)
                }
            }
            // A one-shot act, not a state: a plain row he taps, its words the act it does now.
            Button {
                tap(marks.isUnread ? .read : .unread)
            } label: {
                Row(
                    title: marks.isUnread ? UICopy.markAsRead : UICopy.markAsUnread,
                    detail: marks.isUnread ? receiptNote : nil, state: state(.unread)
                ) {
                    EmptyView()
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .disabled(!isMarkable)
        .fadedAsBlock(!isMarkable)
        .accessibilityHint(isMarkable ? "" : offWhy)
    }

    /// `row`'s second line: why Life refused its newest write, else its own words.
    private func state(_ row: Failure.Row) -> RowState {
        failure.flatMap { $0.row == row ? .refused($0.text) : nil } ?? .known
    }

    /// A notify pick's choices: Default with what it comes to ("Default (Quiet)"), then each level.
    static func notifyChoices(_ fallback: ChatNotify? = nil) -> [(choice: ChatNotify?, name: String)] {
        [(nil, fallback.map { "Default (\($0.title))" } ?? "Default")] + ChatNotify.levels.map { ($0, $0.title) }
    }
}
