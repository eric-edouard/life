import LifeConnector
import LifeUI
import SwiftUI

/// A quiet pill on the thread ("Show earlier", "Show 2 more"): muted words on the faint wash, close to the page
/// (his pick of 9 Dec 2026), 32 high.
struct TintPill: View {
    let title: String

    var body: some View {
        Text(title).font(.line).fontWeight(.medium).foregroundStyle(Palette.muted)
            .padding(.horizontal, Metrics.Spacing.m).frame(minHeight: 32)
            .background(Palette.wash, in: .capsule)
    }
}
