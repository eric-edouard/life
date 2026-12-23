package com.ericedouard.life.pendant

/** The Omi's ring over Bluetooth. Its live audio is never subscribed to: an Omi with custody firmware writes its ring
 * while the link is held, and an older one records only once let go of. */
class OmiLink(private val link: GattLink) : OmiRing {
    /** The ring writes nothing until the clock is set, and a reset forgets it: set before every copy. */
    suspend fun setClock(unixMillis: Long) = link.write(OmiGatt.timeService, OmiGatt.timeWrite, OmiCommand.clock(unixMillis))

    /** Null on an Omi that doesn't say. */
    suspend fun battery() = OmiBattery.of(
        link.read(OmiGatt.batteryService, OmiGatt.batteryLevel), link.read(OmiGatt.settingsService, OmiGatt.charging),
    )

    suspend fun listen() = link.subscribe(OmiGatt.storageService, OmiGatt.storageControl)

    override suspend fun send(command: OmiCommand) = link.write(OmiGatt.storageService, OmiGatt.storageControl, command.bytes)

    override suspend fun next() = OmiNotification.decode(link.notification())
}
