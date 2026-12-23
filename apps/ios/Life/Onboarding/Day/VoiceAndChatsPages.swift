import LifeNavigation
import LifeOnboarding
import LifeUI
import LifeWire
import SwiftUI

/// His voice: speech into words at the computer where it needs a service, then a few lines read aloud.
struct VoicePage: View {
    let walk: SetupWalk
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        DaySwap(id: needsWords, value: needsWords) { needsWords in
            if needsWords { words } else { reading }
        }
    }

    private var needsWords: Bool { !isLit && walk.isToDo("transcription") }

    private var words: some View {
        ComputerMomentPage(
            words: .init(
                title: "Turn speech into words",
                lead: "Your computer needs a service for this.\nPick one there, once.",
                done: "Speech becomes words", doneLead: "Next, your voice."),
            step: "transcription", isLit: false, leave: leave
        ) { _ in LaptopPicture().frame(maxWidth: Metrics.Settings.finishLaptop) }
    }

    private var reading: some View {
        DayPage(
            title: isLit ? "Life knows your voice" : "Teach Life your voice",
            lead: isLit
                ? "It can tell your words from everyone else’s."
                : "Read a few lines aloud, so Life knows\nwhich words are yours."
        ) {
            KnownVoicePicture(isKnown: isLit)
        } foot: {
            DayButton(title: isLit ? "Next" : "Start reading") {
                if isLit { leave(.next) } else { door.open(.settings(.ownerVoice)) }
            }
        }
    }
}

/// The apps people write in, those begun at the computer first; each opens its own sign-in.
struct ChatsPage: View {
    let walk: SetupWalk
    let isLit: Bool
    let leave: (DayLeave) -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Those turned off at the computer only when there is nothing else to offer.
    private var apps: [Integration] {
        let offered = walk.chatApps.filter { $0.setup != .off }
        return offered.isEmpty ? walk.chatApps : offered
    }
    private var hasOne: Bool { apps.contains { $0.setup == .connected } }

    var body: some View {
        DayPage(
            title: isLit ? "Your chats are in" : "Where do people\nwrite to you?",
            lead: isLit ? "Replies wait for your OK, always." : "Life reads them and drafts replies.\nYou send."
        ) {
            if isLit {
                ChatsPicture(apps: apps.filter { $0.setup == .connected })
            } else {
                VStack(spacing: Metrics.Spacing.l) {
                    ForEach(rows, id: \.first?.id) { row in
                        HStack(alignment: .top, spacing: Metrics.Spacing.xs) {
                            ForEach(row) { tile($0) }
                        }
                    }
                }
            }
        } foot: {
            if isLit || hasOne {
                DayButton(title: "Next") { leave(isLit ? .next : .later) }
            } else {
                Text("Tap one to connect it").font(.body15).foregroundStyle(Palette.muted)
                    .frame(minHeight: PillStyle.Size.large.rawValue)
            }
        }
    }

    /// Large text gets two across, so no name breaks.
    private var isWide: Bool { typeSize.isAccessibilitySize }

    /// Four across; a short last row stands in the middle.
    private var rows: [[Integration]] {
        let all = apps
        let across = isWide ? 2 : 4
        return stride(from: 0, to: all.count, by: across).map { Array(all[$0..<min($0 + across, all.count)]) }
    }

    private func tile(_ app: Integration) -> some View {
        let isIn = app.setup == .connected
        return Button {
            open(app)
        } label: {
            VStack(spacing: Metrics.Spacing.s) {
                ProductTile(
                    product: KnownProduct(id: app.network), name: app.name, size: Metrics.Day.appMark)
                VStack(spacing: Metrics.Spacing.optical) {
                    Text(app.name).font(.heading).foregroundStyle(Palette.fg)
                    if let word = word(app) {
                        Text(word).font(.meta).foregroundStyle(isIn ? Palette.ok : Palette.muted)
                    }
                }
                .multilineTextAlignment(.center)
            }
            .frame(width: isWide ? Metrics.Day.app * 2 : Metrics.Day.app)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .disabled(isIn)
        .accessibilityElement(children: .combine)
    }

    /// What tapping it does is plain, unless it stands somewhere already.
    private func word(_ app: Integration) -> String? {
        switch app.setup {
        case .connected: "Connected"
        case .finish: "Finish it"
        case .signInAgain: "Sign in again"
        case .needsKeys: "At your computer"
        case .offered, .off, .unknown, nil: nil
        }
    }

    /// Its sign-in here, or its own step where only the computer can go on.
    private func open(_ app: Integration) {
        guard let network = app.network else { return }
        // One whose check failed may be half added: its sign-in mends that, or says why not.
        if app.canAddFromPhone == true || app.setup == .unknown
            || (app.canReconnectFromPhone == true && !app.needsFullDiskAccess)
        {
            door.open(.settings(.reconnectNetwork(network)))
        } else {
            door.open(.setupStep(.init(id: app.id, isRepair: false)))
        }
    }
}
