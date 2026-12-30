import LifeUI
import LifeWire
import SwiftUI

/// The apps his passwords may be in, one tap each.
struct LoginSourceRows: View {
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(LoginSource.allCases) { source in
                SettingsRowButton(
                    title: source.name,
                    tile: source.product.map { ProductTile(product: $0, name: source.name) },
                    mark: source.product == nil ? .more : nil,
                    id: "logins.source.\(source.rawValue)",
                    zooming: { door.open(.loginSource(source), zoom: .from($0)) })
            }
        }
    }
}

/// "Import logins" in Settings: the same choice as setup's.
struct LoginSourcesSheet: View {
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("Life saves a copy on this \(DestinationCopy.device). You choose when it signs in.")
                .font(.onboardingLead).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            LoginSourceRows()
        }
        .sheetScroll { SheetHeader(title: "Where are your passwords?", close: close) }
        .fittedSheet()
    }
}

/// How the logins come from one app: sent by the app itself, or, as the last resort, in a file.
struct LoginSourceSheet: View {
    let source: LoginSource
    let close: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @State private var wantsFile = false

    var body: some View {
        Group {
            if source.sendsLogins, !wantsFile {
                LoginTransferGuide(source: source) { Motion.animate { wantsFile = true } }
            } else {
                file
            }
        }
        .sheetScroll {
            SheetHeader(
                title: source == .other ? "Bring them in a file" : "Bring them from \(source.name)", close: close)
        }
        .fittedSheet()
    }

    private var file: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ForEach(Array(source.fileSteps.enumerated()), id: \.offset) { index, words in
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                    Text("\(index + 1)").font(.header).foregroundStyle(Palette.muted)
                    Text(words).font(.onboardingLead).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
            Text("Anyone who opens that file can read your passwords. Delete it once your logins are here.")
                .font(.body15).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button("Choose file", action: choose)
                .buttonStyle(.pill(.filled))
                .frame(maxWidth: .infinity)
                .accessibilityIdentifier("logins.chooseFile")
        }
    }

    private func choose() {
        door.open(
            .filesPicker(types: [.commaSeparatedText]) { [door] result in
                guard case .success(let urls) = result, let url = urls.first else { return }
                // After the picker has closed itself.
                Task { door.openLoginImport(.file(url)) }
            }, zoom: .system)
    }
}
