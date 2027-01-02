/// Live screen viewing, stills, input and clipboard operations for his paired computer.
public protocol ComputerScreenLifeAPI: Sendable {
    /// His computer's screen until it ends, told frame by frame (`GET /computer-screen`). A cancel ends it here; the
    /// computer hears of it from a batch that says `end`.
    func viewComputerScreen(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws
    /// One small picture of it as it is now (`GET /computer-screen/still`), or why there is none.
    func readComputerStill() async throws -> ComputerScreen.Still
    /// One batch of his hands on it (`POST /computer-screen/input`); `refused` once its view is over.
    func sendComputerScreenInput(_ batch: ComputerScreen.Batch) async throws
    /// Reads the computer's clipboard for the open view (`GET /computer-screen/clipboard`).
    func readComputerClipboard(view: String) async throws -> ComputerScreen.ClipboardContent
    /// Writes UTF-8 text (up to 64 KB) to the computer's clipboard (`POST /computer-screen/clipboard`).
    func writeComputerClipboard(_ write: ComputerScreen.ClipboardWrite) async throws
}
