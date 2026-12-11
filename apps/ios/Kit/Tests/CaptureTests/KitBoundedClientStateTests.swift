import Testing
@testable import Capture

/// Regression case `kit-bounded-client-state`: the transport's event stream keeps a fixed newest buffer.
@Test func coreBluetoothEventStreamUsesANewestBuffer() {
    #expect(CoreBluetoothTransport.eventStreamBufferCapacity == 256)
}
