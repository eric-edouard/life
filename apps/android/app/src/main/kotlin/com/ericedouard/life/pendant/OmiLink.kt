package com.ericedouard.life.pendant

import java.util.UUID

/** The Omi's ring and live audio over Bluetooth. Live audio is subscribed only after `CUSTODY_ENABLE` ACK grants
 * `OMI_CAP_LIVE_PERSIST` (custody firmware) or right after `INFO` with phone-side disk persistence (pre-custody). */
class OmiLink(private val link: GattLink) : OmiDevice {
    override suspend fun setClock(unixMillis: Long) = link.write(OmiGatt.timeService, OmiGatt.timeWrite, OmiCommand.clock(unixMillis))

    override suspend fun battery() = OmiBattery.of(
        link.read(OmiGatt.batteryService, OmiGatt.batteryLevel), link.read(OmiGatt.settingsService, OmiGatt.charging),
    )

    override suspend fun firmware(): String? = text(OmiGatt.firmwareRevision)

    override suspend fun model(): String? = text(OmiGatt.modelNumber)

    private suspend fun text(characteristic: UUID) =
        link.read(OmiGatt.deviceInformation, characteristic)?.decodeToString()?.trim { it <= ' ' }?.ifEmpty { null }

    suspend fun listen() = link.subscribe(OmiGatt.storageService, OmiGatt.storageControl)

    /** Subscribes to live audio packets on `OmiGatt.audioData`; throws on failure so caller can fail safe. */
    override suspend fun startLiveAudio(onPacket: (ByteArray) -> Unit) =
        link.subscribeWithListener(OmiGatt.audioService, OmiGatt.audioData, onPacket)

    /** Best-effort unsubscribe from live audio (`OmiGatt.audioData`). */
    override suspend fun stopLiveAudio() = link.unsubscribe(OmiGatt.audioService, OmiGatt.audioData)

    /** Calls `tapped` at each single tap of its button, on Android's own thread. One without a button never does. */
    override suspend fun startButtonTaps(onTap: () -> Unit) =
        link.hear(OmiGatt.buttonService, OmiGatt.button) { if (isSingleTap(it)) onTap() }

    /** Kept for direct callers (`SyncService`); delegates to [startButtonTaps]. */
    suspend fun hearTaps(tapped: () -> Unit) = startButtonTaps(tapped)

    override suspend fun send(command: OmiCommand) = link.write(OmiGatt.storageService, OmiGatt.storageControl, command.bytes)

    override suspend fun setLightBrightness(level: Int): Boolean = try {
        link.write(OmiGatt.settingsService, OmiGatt.dimRatio, byteArrayOf(level.coerceIn(0, 100).toByte()))
        true
    } catch (_: ProtocolException) {
        false
    } catch (_: IllegalStateException) {
        false
    }

    override suspend fun next() = OmiNotification.decode(link.notification())

    override suspend fun nextUntimed() = OmiNotification.decode(link.notifications.receive())

    internal companion object {
        /** A little-endian number: 2 and up are a double tap, a hold, down and up. */
        fun isSingleTap(value: ByteArray) = value.size >= 4 && value.take(4) == listOf<Byte>(1, 0, 0, 0)
    }
}
