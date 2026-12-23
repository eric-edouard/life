#if DEBUG
    /// A preview's made-up data, read as the app reads it. Data that doesn't parse stops the preview and says why.
    func madeUp<Value>(_ read: () throws -> Value) -> Value {
        do { return try read() } catch { preconditionFailure("Made-up data doesn’t parse: \(error)") }
    }
#endif
