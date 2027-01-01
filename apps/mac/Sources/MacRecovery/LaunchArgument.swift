/// The words Life.app is started with. A new one is added to `known`, or Life refuses to start with it.
public enum LaunchArgument {
    /// What a start with some arguments does.
    public enum Use: Equatable, Sendable {
        /// Says the word Life doesn't know and ends.
        case refuse(String)
        case start
        /// Prints Life's version and ends.
        case version
    }

    /// What a machine passes to the Life it opens, so no window opens by itself: `tools/swap-life.sh` after a release and
    /// `LifeRecovery` after an update it finished or put back.
    public static let byMachine = "--by-machine"
    /// Passed to the Life a move to Applications opens: a launch that carries it and still isn't where it belongs moves no
    /// further.
    public static let relaunched = "--life-relaunched"

    /// The app window was open before Life started itself again, so it comes back.
    public static let reopensWindow = "--reopens-window"

    private static let known: Set<String> = [byMachine, relaunched, reopensWindow]

    /// The same words on every try, so a second launch knows what the first did.
    public static func byMachine(reopensWindow isOpen: Bool) -> [String] {
        isOpen ? [byMachine, reopensWindow] : [byMachine]
    }

    /// `arguments` without the program's own path. Only a `--` word can be refused: macOS and Xcode pass theirs with one
    /// dash (`-psn_…`, `-NS…`, `-Apple…`) and values with none, and those always start Life.
    public static func use(of arguments: [String]) -> Use {
        if arguments.contains("--version") { return .version }
        let unknown = arguments.first { $0.hasPrefix("--") && $0 != "--" && !known.contains($0) }
        return unknown.map { .refuse($0) } ?? .start
    }
}
