import AVFAudio
import Accessibility
import FieldDictation
import Library
import LifeUI
import ServerAPI
import SwiftUI

struct ProblemLine: View {
    let problem: Dictation.Problem
    let fix: () -> Void

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(problem.line).font(.line).foregroundStyle(Palette.flag)
            if let link = problem.fix { QuietChip(link.title, symbol: link.symbol, action: fix) }
        }
    }
}
