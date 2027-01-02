import SafariServices
import SwiftUI

/// A web page in the system's own browser sheet, with his saved cards and passwords (`OutsideThread.checkoutPage`). Life
/// sees nothing of it.
struct SafariPage: View {
    let url: URL
    let close: () -> Void

    var body: some View {
        Safari(url: url, close: close)
            .ignoresSafeArea()
            // A pull at the top of the page would lose what he typed: Close alone leaves.
            .interactiveDismissDisabled()
    }

    private struct Safari: UIViewControllerRepresentable {
        let url: URL
        let close: () -> Void

        func makeCoordinator() -> Coordinator { Coordinator(close: close) }

        func makeUIViewController(context: Context) -> SFSafariViewController {
            let page = SFSafariViewController(url: url)
            page.dismissButtonStyle = .close
            page.delegate = context.coordinator
            return page
        }

        func updateUIViewController(_: SFSafariViewController, context _: Context) { /* One page, opened once. */  }
    }

    final class Coordinator: NSObject, SFSafariViewControllerDelegate {
        private let close: () -> Void

        init(close: @escaping () -> Void) { self.close = close }

        func safariViewControllerDidFinish(_: SFSafariViewController) { close() }
    }
}
