import Foundation
import SwiftUI

/// The update of a build that follows main (`tools/build-and-swap.sh`): it has no Sparkle feed, so its menu asks the
/// release job on this Mac. A public release carries no `LifeMainUpdater` and uses `MacUpdates`.
enum MainUpdate {
    static func script(in bundle: Bundle = .main) -> URL? {
        guard let path = bundle.object(forInfoDictionaryKey: "LifeMainUpdater") as? String, !path.isEmpty,
            FileManager.default.fileExists(atPath: path)
        else { return nil }
        return URL(filePath: path)
    }

    /// Asks for the newest version; the job builds and swaps by itself. Its first line says what happens, or why not.
    static func ask(_ script: URL) async -> String {
        let answer = await Helper.run(
            executable: URL(filePath: "/bin/zsh"), [script.path, "now", "mac"],
            environment: ProcessInfo.processInfo.environment)
        return answer.out.split(whereSeparator: \.isNewline).first.map(String.init)
            ?? "Life couldn’t check for updates. Try again."
    }
}

struct MainUpdateRow: View {
    let script: URL
    @State private var isAsking = false
    @State private var answer: String?

    var body: some View {
        Button {
            ask()
        } label: {
            VStack(alignment: .leading, spacing: Brand.Spacing.xs) {
                HStack(spacing: Brand.Spacing.s) {
                    Text("Check for Updates…")
                    Spacer()
                    if isAsking { Spinner() }
                }
                if let answer, !isAsking {
                    Text(answer)
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(Brand.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(isAsking)
        .menuRow()
    }

    private func ask() {
        isAsking = true
        Task {
            answer = await MainUpdate.ask(script)
            isAsking = false
        }
    }
}
