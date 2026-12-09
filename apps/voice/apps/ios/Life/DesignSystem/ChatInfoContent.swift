import LifeConnector
import LifeUI
import SwiftUI

/// A chat's info (`.chatInfo`, §8.3 "The chat info sheet"), opened from its page's head: its faces and name over its
/// network and who is in it, its network's trouble when it can't send (silence while it can), "Open in <app>" (off,
/// saying it comes with the next update, until the chat's open link: PR B), then everything Life alone keeps about it,
/// under "Only in Life": Pin, Mute (until when) and Archive as their state, Mark as unread (or read) as a tap, and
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
    }

    let faces: [ChatFace]
    var more = 0
    let name: String
    /// "WhatsApp · 7 people".
    let subline: String
    /// Its networks, newest first: one, or a merged chat's, marked beside its subline.
    let networks: [String]
    /// Why its network can't send ("Telegram is signed out on your computer"); nil while it can.
    var networkTrouble: String?
    var marks: Marks
    /// Whether the marks act: off out of reach, `offWhy` saying why.
    var isMarkable = true
    var offWhy = ""
    /// The last mark he tapped here, when Life refused it.
    var failure: String?
    let showsHidden: Bool
    var tap: (ChatMarkTap) -> Void = { _ in }
    var showHidden: (Bool) -> Void = { _ in }

    var body: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            identity
            if let networkTrouble {
                NoticeBlock(title: networkTrouble, message: "Everything below still works here", mark: .alert)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(Motion.appears)
            }
            // PR B: the page's open link (`ChatOpen`) turns this on, gated on the app being there.
            RowGroup(surface: .sheet) {
                Row(title: "Open in \(Channel.name(networks.first))", detail: "Comes with the next update")
                    .disabled(true).opacity(Metrics.Opacity.faded)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                RowGroup(label: "Only in Life", surface: .sheet) {
                    markRows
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

    private var markRows: some View {
        Group {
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
            // A one-shot act, not a state: a plain row he taps, its words the act it does now.
            Button {
                tap(marks.isUnread ? .read : .unread)
            } label: {
                Row(title: marks.isUnread ? "Mark as read" : "Mark as unread") { EmptyView() }.contentShape(.rect)
            }
            .buttonStyle(.plain)
        }
        .disabled(!isMarkable)
        .opacity(isMarkable ? 1 : Metrics.Opacity.faded)
        .accessibilityHint(isMarkable ? "" : offWhy)
    }

    private static func words(of mute: ChatMarkTap.Mute) -> String {
        switch mute {
        case .hour: "For 1 hour"
        case .eightHours: "For 8 hours"
        case .week: "For 1 week"
        case .always: "Always"
        }
    }
}
