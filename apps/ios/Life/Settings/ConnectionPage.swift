import Library
import LifeThreadState
import LifeUI
import MacLink
import ServerAPI
import SwiftUI
import Upload

/// One connection, as the "connection" turn shows it, for Life and the pendant server alike: whether it works, where it is paired, "Check now" with
/// the lines it ticks, and "Pair again" by pasting the link. Everything it shows is a state the stores already hold
/// (`LifeStore.link`, `SyncStore.summary`), the same ones the Settings row and Diagnostics read. The server's page also
/// says what waits for it and the edits it refused.
struct ConnectionPage: View {
    let connection: Connection
    var onPair: (() -> Void)?
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var isChecking = false
    @State private var isChecked = false

    private var address: URL? { connection == .life ? life.pairedOrigin : sync.server }
    private var link: LinkState { connection == .life ? life.link : sync.link }
    private var outcome: CheckOutcome { connection == .life ? life.outcome : sync.outcome }
    private var checkedAt: Date? { connection == .life ? cards.read.loadedAt : sync.feed.pulledAt }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            status
            actions
            if address != nil {
                if let lines {
                    RowGroup(surface: .sheet) { CheckLines(lines: lines).padding(Metrics.Spacing.l) }.appears()
                }
                RowGroup(surface: .sheet) {
                    Row(title: "Address") {
                        Text(address?.addressWords ?? "").font(.line).foregroundStyle(Palette.muted)
                    }
                    if connection == .server, let mac = DeviceToken.app.macLink {
                        Row(title: "Link") { Text(mac.fingerprint).font(.line).foregroundStyle(Palette.muted) }
                    }
                }
                if connection == .server { waiting }
            }
        }
        .motion(Motion.standard, value: lines?.count)
        .motion(Motion.standard, value: sync.pending.refused.count)
    }

    // MARK: Status

    private var status: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            (isChecking ? LinkState.checking : link).mark
            if address == nil {
                Text(
                    connection == .life
                        ? "Inbox and Matters need Life on your computer." : "Recording goes on; nothing is sent."
                )
                .font(.line).foregroundStyle(Palette.muted)
            } else if let reason = isChecking ? nil : ConnectionCheck.reason(connection, outcome) {
                Text(reason).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            } else if let checkedAt {
                Text("Checked \(checkedAt.formatted(.relative(presentation: .named)))").font(.line)
                    .foregroundStyle(Palette.muted)
            }
        }
    }

    /// The three lines: under way while it checks, then what the state says; none until something was checked or failed.
    private var lines: [CheckLine]? {
        if isChecking { return ConnectionCheck.lines(connection, nil) }
        if outcome != .works || isChecked { return ConnectionCheck.lines(connection, outcome) }
        return nil
    }

    // MARK: What waits (the server)

    @ViewBuilder private var waiting: some View {
        let summary = sync.summary
        RowGroup(label: GlanceCopy.waiting, surface: .sheet) {
            if let uploads = sync.uploads, uploads.unsent > .zero {
                Row(title: "Audio to upload") {
                    Text(DurationText.string(uploads.unsent, width: .wide)).font(.line).foregroundStyle(Palette.muted)
                }
            }
            if let error = sync.uploads?.lastError {
                // It tries again on its own; the owner sees why it hasn't gone yet.
                Row(title: "Upload failing", detail: error) { StateGlyph.flag }
            }
            if summary.editsWaiting > 0 {
                Row(title: "Your edits to send") {
                    Text("\(summary.editsWaiting)").font(.line).foregroundStyle(Palette.muted)
                }
            }
            if let packs = sync.backup?.packs, packs > 0 {
                Row(title: "Recordings to back up") {
                    Text(packs == 1 ? "1 file" : "\(packs) files").font(.line).foregroundStyle(Palette.muted)
                }
            }
            ForEach(sync.waiting.sorted { $0.key.rawValue < $1.key.rawValue }, id: \.key) { reason, count in
                Row(title: reason.sentence) {
                    Text(conversationCount(count)).font(.line).foregroundStyle(Palette.muted)
                }
            }
        }
        if !sync.pending.refused.isEmpty {
            RowGroup(label: "Refused by the server", labelColor: Palette.flag, surface: .sheet) {
                ForEach(sync.pending.refused, id: \.id) { edit in
                    Row(title: Self.name(edit.intent), detail: edit.refused) {
                        RowButton(title: "OK") { Task { await sync.dismiss(edit.id) } }
                    }
                }
            }
            .appears()
        }
    }

    private static func name(_ intent: OwnerIntent) -> String {
        switch intent {
        case .playbackQuiet: "A played-out stretch"
        case .dictationQuiet: "A dictated stretch"
        }
    }

    // MARK: Actions

    @ViewBuilder private var actions: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if address != nil {
                if outcome == .works || isChecking {
                    Button("Check now") { Task { await check() } }.buttonStyle(.pill(.quiet, isBusy: isChecking))
                        .accessibilityIdentifier("connection.check")
                } else {
                    Button(PhoneCopy.tryAgain) { Task { await check() } }.buttonStyle(.pill(.filled))
                        .accessibilityIdentifier("connection.check")
                }
            }
            if address != nil {
                Button("Forget") {
                    door?.open(
                        .confirm(
                            .init(
                                title: connection == .life ? "Forget this computer?" : "Forget voice server?",
                                message: connection == .life
                                    ? "Your phone will disconnect from Life until you pair again."
                                    : "Your phone will stop uploading audio to this voice server until you pair again.",
                                action: "Forget", isDestructive: true
                            ) {
                                if connection == .life {
                                    life.forgetPairing()
                                } else {
                                    Task { await sync.forgetPairing() }
                                }
                            }))
                }.buttonStyle(.pill(.quiet))
            }
            RowGroup(surface: .sheet) {
                Row(title: address != nil ? GlanceCopy.pairAgain : GlanceCopy.pair) {
                    RowButton(title: GlanceCopy.pair) {
                        if let onPair {
                            onPair()
                        } else {
                            door?.open(.settings(.phone(.pair)))
                        }
                    }
                }
            }
        }
    }

    private func check() async {
        isChecking = true
        if connection == .life { await life.refreshItems() } else { await sync.checkNow() }
        isChecking = false
        isChecked = true
    }
}
