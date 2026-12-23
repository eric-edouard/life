package com.ericedouard.life.connector

/** The thread's sizes and gaps as he set them, as Life wrote them (`read_design_catalog`, read by `Design.of`). */
suspend fun LifeAPI.readDesignCatalog(): String = call("read_design_catalog")
