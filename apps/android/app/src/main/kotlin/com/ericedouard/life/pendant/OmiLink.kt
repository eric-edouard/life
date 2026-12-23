package com.ericedouard.life.pendant

import java.util.UUID

/** The Omi's ring over Bluetooth. Its live audio is never subscribed to: an Omi with custody firmware writes its ring
 * while the link is held, and an older one records only once let go of. */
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

    override suspend fun send(command: OmiCommand) = link.write(OmiGatt.storageService, OmiGatt.storageControl, command.bytes)

    override suspend fun next() = OmiNotification.decode(link.notification())
}
