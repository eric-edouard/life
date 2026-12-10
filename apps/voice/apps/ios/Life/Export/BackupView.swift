import Export
import Library
import LifeUI
import SwiftUI
import UniformTypeIdentifiers

/// "Backup & restore", the "backup" turn: iOS's share sheet and Files picker stay outside. A full private backup is separate from ordinary exports.
struct BackupView: View {
    @Environment(\.library) private var library
    @State private var store = BackupStore()
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            if let lastSwitch = store.lastSwitch {
                Text("Last library switch: \(lastSwitch)").font(.line).foregroundStyle(Palette.muted)
            }
            status
            Group {
                Text(
                    "Everything needed to restore: raw recordings, the library and its edits waiting to sync, and the "
                        + "timeline, in one ZIP with checksums. Playback audio is rebuilt from the recordings, and "
                        + "what was uploaded from the server, so both are left out."
                )
                .font(.line).foregroundStyle(Palette.muted)
                Button("Create backup") { store.backUp(library: library) }.buttonStyle(.pill(.filled))
                Text(
                    "To restore, unzip the backup in Files first. It is checked completely, then restored into a new "
                        + "folder; the current library is never changed."
                )
                .font(.line).foregroundStyle(Palette.muted)
                Button("Restore from a backup folder") {
                    door?.open(
                        .filesPicker(types: [.folder]) { result in
                            switch result {
                            case .success(let folders): if let folder = folders.first { store.restore(folder) }
                            case .failure(let error): store.fail(error)
                            }
                        })
                }.buttonStyle(.pill(.quiet))
            }
            .disabled(store.isWorking)
        }
    }

    @ViewBuilder private var status: some View {
        switch store.state {
        case .idle:
            EmptyView()
        case .working(let label):
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.fg)
                Text(label)
            }
            Button(PhoneCopy.cancel, role: .cancel) { store.cancel() }
        case .backedUp(let zip):
            ShareLink("Share backup", item: zip).buttonStyle(.pill(.filled))
        case .restored(let report):
            if report.alreadyRestored {
                Text("This backup was already restored into \(report.location.lastPathComponent). Nothing changed.")
            } else {
                Text(
                    "Restored \(report.conversations) conversations and \(report.pages) recorded pages into "
                        + "\(report.location.lastPathComponent).")
            }
            ForEach(Array(report.unsupported.enumerated()), id: \.offset) { _, item in
                Text("Not restored: \(item.what). \(item.reason)")
            }
            Button("Use this restored library") {
                door?.open(
                    .confirm(
                        .init(
                            title: "Use this restored library?",
                            message:
                                "The next time Life opens, before anything else, the current library (recordings, "
                                + "transcripts, people) is moved aside to a lifelog-previous folder in the app’s "
                                + "storage, where it is kept and never deleted, and the restored library takes its place. "
                                + "Anything recorded or changed since this backup stays only in that previous folder. "
                                + "Playback audio is rebuilt from the restored recordings. If any step fails, the current "
                                + "library stays.",
                            action: "Use it from the next launch", isDestructive: true
                        ) { store.use(report) }))
            }
            .buttonStyle(.pill(.filled))
        case .switchScheduled:
            Text(
                "Life switches to the restored library the next time it opens. Close it from the app switcher, "
                    + "then open it again.")
        case .failed(let message):
            Text("Failed: \(message)")
            Button("OK") { store.reset() }.buttonStyle(.pill(.quiet))
        }
    }
}

#if DEBUG
    #Preview {
        BackupView()
            .previewSync()
    }
#endif
