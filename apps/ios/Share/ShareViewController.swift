import LifeUI
import SwiftUI
import UIKit

/// Life in the share sheet: what he shared goes to `SharedInbox`, then Life opens with it in the composer. Nothing is
/// sent, and nothing leaves the phone, here: no network, no Keychain, no pairing.
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareView(run: ShareRun(context: extensionContext)))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

/// What it is doing, and, only when he must know, what stayed out or that he opens Life himself.
private struct ShareView: View {
    let run: ShareRun
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            Spacer()
            Glyph(.life, size: Metrics.tapTarget).foregroundStyle(Palette.fg)
            Text(title).font(.profileName).foregroundStyle(Palette.fg)
            if let detail {
                Text(detail).font(.body15).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Button(action: run.tapped) {
                Text(button).font(.bodyStrong).foregroundStyle(isAdding ? Palette.fg : Palette.on)
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget + Metrics.Spacing.s)
                    .background(isAdding ? Palette.tint : Palette.fg, in: .capsule)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("share.button")
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, Metrics.gutter).padding(.vertical, Metrics.Spacing.l)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.bg.ignoresSafeArea())
        .onAppear { run.start(openURL: openURL) }
    }

    private var isAdding: Bool { run.step == .adding }

    private var title: String {
        switch run.step {
        case .adding: "Adding to Life…"
        case .added: "Added to Life"
        case .leftOut(_, let isSomeAdded): isSomeAdded ? "Some of it couldn’t be added" : "Couldn’t add it"
        }
    }

    private var detail: String? {
        switch run.step {
        case .adding: nil
        case .added: "Open Life to send it."
        case .leftOut(let lines, _): lines.joined(separator: "\n")
        }
    }

    private var button: String {
        switch run.step {
        case .adding: PhoneCopy.cancel
        case .added: GlanceCopy.done
        case .leftOut(_, let isSomeAdded): isSomeAdded ? PhoneCopy.continueAction : GlanceCopy.close
        }
    }
}
