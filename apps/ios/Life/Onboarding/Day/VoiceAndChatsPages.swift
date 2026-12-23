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
        if !isLit, walk.isToDo("transcription") {
            ComputerMomentPage(
                words: .init(
                    title: "Turn speech into words",
                    lead: "Your computer needs a service for this. Pick one there, once.",
                    done: "Speech becomes words", doneLead: "Next, your voice."),
                step: "transcription", isLit: false, leave: leave
            ) { _ in LaptopPicture().frame(maxWidth: Metrics.Settings.finishLaptop) }
        } else {
            DayPage(
                title: isLit ? "Life knows your voice" : "Teach Life your voice",
                lead: isLit
                    ? "It can tell your words from everyone else’s."
                    : "Read a few lines aloud, so Life knows which words are yours."
            ) {
                KnownVoicePicture(isKnown: isLit)
            } foot: {
                DayButton(title: isLit ? "Next" : "Start reading") {
                    if isLit { leave(.next) } else { door.open(.settings(.ownerVoice)) }
                }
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

    private var apps: [Integration] { walk.chatApps.filter { $0.setup != .off } }
    private var hasOne: Bool { apps.contains { $0.setup == .connected } }

    var body: some View {
        DayPage(
            title: isLit ? "Your chats are in" : "Where do people write to you?",
            lead: isLit ? "Replies wait for your OK, always." : "Life reads them and drafts replies. You send."
        ) {
            if isLit {
                ChatsPicture(apps: apps.filter { $0.setup == .connected })
            } else {
                LazyVGrid(
                    columns: [GridItem(.adaptive(minimum: Metrics.Day.app), spacing: Metrics.Spacing.s)],
                    spacing: Metrics.Spacing.s
                ) {
                    ForEach(apps) { tile($0) }
                }
            }
        } foot: {
            if isLit || hasOne { DayButton(title: "Next") { leave(isLit ? .next : .later) } }
        }
    }

    private func tile(_ app: Integration) -> some View {
        let isIn = app.setup == .connected
        return Button {
            open(app)
        } label: {
            VStack(spacing: Metrics.Spacing.s) {
                ProductTile(
                    product: KnownProduct(id: app.network), name: app.name, size: Metrics.Chat.rowFace)
                Text(app.name).font(.heading).foregroundStyle(Palette.fg)
                Text(word(app)).font(.line).foregroundStyle(isIn ? Palette.ok : Palette.muted)
            }
            .padding(.vertical, Metrics.Spacing.m)
            .frame(maxWidth: .infinity)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .disabled(isIn)
        .accessibilityElement(children: .combine)
    }

    private func word(_ app: Integration) -> String {
        switch app.setup {
        case .connected: "Connected"
        case .finish: "Finish it"
        case .signInAgain: "Sign in again"
        case .needsKeys: "At your computer"
        case .offered, .off, .unknown, nil: "Connect"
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
