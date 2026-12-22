import LifeWire

extension ChatPageStore {
    /// Whether the shown message at `index` came through another network than the one before it: a merged chat marks it.
    /// False for the oldest one held, and past either end.
    public func isNetworkChange(at index: Int) -> Bool {
        guard index > 0, shown.indices.contains(index) else { return false }
        return shown[index].message.chat.source != shown[index - 1].message.chat.source
    }
}
