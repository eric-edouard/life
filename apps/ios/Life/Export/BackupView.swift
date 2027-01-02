import Export
import Library
import LifeUI
import SwiftUI
import UniformTypeIdentifiers

/// Copy of recordings on this iPhone: save one file, or put one back without replacing the current library.
struct BackupView: View {
    @Environment(\.library) private var library
    @State private var store = BackupStore()
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            PhoneCopyPicture()
                .padding(.vertical, Metrics.Spacing.s)
            if let lastSwitch = store.lastSwitch {
                Text(lastSwitch).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            status
            Group {
                Button("Save a copy") { store.backUp(library: library) }.buttonStyle(.pill(.filled))
                Button("Put a copy back") {
                    door?.open(
                        .mediaPicker(
                            .files(types: [.folder]) { result in
                                switch result {
                                case .success(let folders): if let folder = folders.first { store.restore(folder) }
                                case .failure(let error): store.fail(error)
                                }
                            }), zoom: .system)
                }
                .buttonStyle(.pill(.quiet))
            }
            .disabled(store.isWorking)
            Text("Putting one back never replaces what is on this iPhone. Unzip a saved file in Files first.")
                .font(.body15).foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.top, Metrics.Spacing.s)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var status: some View {
        switch store.state {
        case .idle:
            EmptyView()
        case .working(let label):
            HStack(spacing: Metrics.Spacing.s) {
                Spinner(size: .small).foregroundStyle(Palette.fg)
                Text(label).font(.line).foregroundStyle(Palette.fg)
            }
            Button(PhoneCopy.cancel, role: .cancel) { store.cancel() }.buttonStyle(.pill(.quiet))
        case .backedUp(let zip):
            ShareLink("Share copy", item: zip).buttonStyle(.pill(.filled))
        case .restored(let report):
            if report.alreadyRestored {
                Text("This copy was already restored into \(report.location.lastPathComponent). Nothing changed.")
                    .font(.line).foregroundStyle(Palette.muted)
            } else {
                Text(
                    "Restored \(report.conversations) conversations and \(report.pages) recorded pages into "
                        + "\(report.location.lastPathComponent)."
                )
                .font(.line).foregroundStyle(Palette.fg)
            }
            ForEach(Array(report.unsupported.enumerated()), id: \.offset) { _, item in
                Text("Not restored: \(item.what). \(item.reason)").font(.line).foregroundStyle(Palette.muted)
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
                        ) { store.use(report) }), zoom: .system)
            }
            .buttonStyle(.pill(.filled))
        case .switchScheduled:
            Text(
                "Life switches to the restored library the next time it opens. Close it from the app switcher, "
                    + "then open it again."
            )
            .font(.line).foregroundStyle(Palette.ok)
        case .failed(let message):
            Text(message).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            Button("OK") { store.reset() }.buttonStyle(.pill(.quiet))
        }
    }
}

/// Phone with recordings waveform, green link, and folder.
private struct PhoneCopyPicture: View {
    private static let box = CGSize(width: 306, height: 124)

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / Self.box.width, size.height / Self.box.height)
            context.translateBy(
                x: (size.width - Self.box.width * scale) / 2, y: (size.height - Self.box.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            context.fill(
                Path(roundedRect: CGRect(x: 48, y: 14, width: 52, height: 96), cornerRadius: 12, style: .continuous),
                with: .color(Palette.frame))
            context.fill(
                Path(roundedRect: CGRect(x: 53, y: 19, width: 42, height: 86), cornerRadius: 7.5, style: .continuous),
                with: .color(Palette.paper))
            for (x, half) in [(62.0, 0.5), (68.0, 7.0), (74.0, 14.0), (80.0, 6.0), (86.0, 1.0)] {
                var bar = Path()
                bar.move(to: CGPoint(x: x, y: 62 - half))
                bar.addLine(to: CGPoint(x: x, y: 62 + half))
                context.stroke(bar, with: .color(Palette.fg), style: StrokeStyle(lineWidth: 3.4, lineCap: .round))
            }
            var link = Path()
            link.move(to: CGPoint(x: 116, y: 62))
            link.addLine(to: CGPoint(x: 164, y: 62))
            context.stroke(link, with: .color(Palette.ok), style: StrokeStyle(lineWidth: 6, lineCap: .round))
            var folder = Path()
            folder.move(to: CGPoint(x: 184, y: 36))
            folder.addQuadCurve(to: CGPoint(x: 191, y: 29), control: CGPoint(x: 184, y: 29))
            folder.addLine(to: CGPoint(x: 211, y: 29))
            folder.addLine(to: CGPoint(x: 219, y: 38))
            folder.addLine(to: CGPoint(x: 255, y: 38))
            folder.addQuadCurve(to: CGPoint(x: 262, y: 45), control: CGPoint(x: 262, y: 38))
            folder.addLine(to: CGPoint(x: 262, y: 89))
            folder.addQuadCurve(to: CGPoint(x: 255, y: 96), control: CGPoint(x: 262, y: 96))
            folder.addLine(to: CGPoint(x: 191, y: 96))
            folder.addQuadCurve(to: CGPoint(x: 184, y: 89), control: CGPoint(x: 184, y: 96))
            folder.closeSubpath()
            context.fill(folder, with: .color(Palette.frame))
            let front = UnevenRoundedRectangle(
                topLeadingRadius: 0, bottomLeadingRadius: 7, bottomTrailingRadius: 7, topTrailingRadius: 0)
            context.fill(front.path(in: CGRect(x: 184, y: 52, width: 78, height: 44)), with: .color(Palette.line))
        }
        .frame(height: Metrics.Settings.connectionPicture)
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    #Preview {
        BackupView()
            .previewSync()
    }
#endif
