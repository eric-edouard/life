import LifeAppCore
import SwiftUI

struct FlowLinesView: View {
    let flow: Flow
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Brand.Spacing.m) {
            ForEach(Array(flow.lines.enumerated()), id: \.offset) { index, line in
                VStack(alignment: .leading, spacing: Brand.Spacing.compact) {
                    StepLine(number: index + 1, words: line.text, wait: line.wait, state: state(index))
                    if index == flow.at, !flow.failed, let page = flow.opened {
                        OpenedInBrowser(page: page).padding(.leading, Brand.Spacing.flowIndent)
                    }
                    if index == flow.at, let why = flow.why {
                        HStack(spacing: Brand.Spacing.row) {
                            Text(why).font(Brand.sans(Brand.TextSize.line)).foregroundStyle(Brand.flag)
                            Chip(words: line.fix, small: true, act: retry)
                        }
                        .padding(.leading, Brand.Spacing.flowIndent)
                    }
                }
            }
        }
    }

    private func state(_ index: Int) -> StepLine.State {
        index < flow.at ? .done : index > flow.at ? .later : flow.failed ? .failed : .now
    }
}

/// One line of steps run in order (the design's `.steps li`): its number in a disc, a tick once it ran, the ink disc with
/// a spinner and how long while it runs, the flag on one that failed.
