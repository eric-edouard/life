package com.ericedouard.life.settings

import kotlinx.serialization.json.JsonObject
import com.ericedouard.life.connector.LifeAPI

/** The thread's sizes and gaps as he set them, as Life wrote them (`read_design_catalog`, read by `Design.of`). */
suspend fun LifeAPI.readDesignCatalog(): String = call("read_design_catalog")

/** One change of the look (`change_design`: a basic set, all reset, the last one undone); answers the whole catalog, as
 * `readDesignCatalog`. */
suspend fun LifeAPI.changeDesign(change: JsonObject): String =
    call("change_design", JsonObject(mapOf("change" to change)), isChange = true)
