import LifeWire
import SwiftUI

/// The one command Life runs as administrator on his yes, whole and as Life wrote it, with the computer it runs on, the
/// files it uses that other programs can change, and what the asker says it affects.
public struct CommandBox: View {
    let command: AdminCommand

    public init(command: AdminCommand) { self.command = command }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text(verbatim: command.commandLine)
                .font(.codeInline).foregroundStyle(Palette.fg).textSelection(.enabled)
                .accessibilityLabel("Command: \(command.commandLine)")
            Group {
                Text("On \(command.computer)")
                ForEach(command.uses, id: \.self) { path in Text("Also uses \(path). Other programs can change it.") }
                if let affects = command.affects { Text("The agent says it affects: \(affects)") }
            }
            .font(.line).foregroundStyle(Palette.muted)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.l)
        .cardGlass()
    }
}
