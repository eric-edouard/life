// The server's client, generated from its contract (`apps/server/openapi.json`) at build time: nothing generated is
// committed, so a changed contract only needs a rebuild. Only what the phone calls is generated (`phoneSpec`): the rest
// holds shapes the Kotlin generator cannot compile (a oneOf interface, an enum default) and this app never reads.
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.openapi.generator)
}

val generated = layout.buildDirectory.dir("generated/openapi")
val phoneSpec = layout.buildDirectory.file("phone-openapi.json")

/** The contract cut to `phonePaths` and the schemas they reach, `PageBatch` (sent as a JSON string) among them. */
val trimSpec by tasks.registering {
    val source = rootDir.resolve("../voice-server/openapi.json")
    val target = phoneSpec.get().asFile
    val phonePaths = setOf("/sources/{sourceId}/pages/{firstPage}", "/sources/{sourceId}/presses")
    inputs.file(source)
    outputs.file(target)
    doLast {
        @Suppress("UNCHECKED_CAST")
        val spec = groovy.json.JsonSlurper().parse(source) as MutableMap<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val components = spec["components"] as Map<String, Any?>
        @Suppress("UNCHECKED_CAST")
        val schemas = components["schemas"] as Map<String, Any?>
        val kept = mutableSetOf<String>()
        fun walk(node: Any?) {
            when (node) {
                is Map<*, *> -> node.forEach { (key, value) ->
                    val name = (value as? String)?.takeIf { key == "\$ref" }?.substringAfterLast('/')
                    if (name == null) walk(value) else if (kept.add(name)) walk(schemas[name])
                }
                is List<*> -> node.forEach(::walk)
            }
        }
        spec["paths"] = (spec["paths"] as Map<*, *>).filterKeys { it in phonePaths }
        walk(spec["paths"])
        if (kept.add("PageBatch")) walk(schemas["PageBatch"])
        spec["components"] = components + ("schemas" to schemas.filterKeys { it in kept })
        target.writeText(groovy.json.JsonOutput.toJson(spec))
    }
}

openApiGenerate {
    generatorName.set("kotlin")
    library.set("jvm-okhttp4")
    inputSpec.set(phoneSpec)
    // Read through its address: the generator takes a plain path as one, and a folder's space breaks it.
    remoteInputSpec.set(phoneSpec.map { it.asFile.toURI().toString() })
    outputDir.set(generated.get().asFile.path)
    packageName.set("com.ericedouard.life.api")
    configOptions.set(mapOf("serializationLibrary" to "kotlinx_serialization", "omitGradleWrapper" to "true"))
    // Page indices reach 2^40 (the flash life band); tuples (`prefixItems`) are read as JSON.
    typeMappings.set(mapOf("integer" to "kotlin.Long", "number" to "kotlin.Double", "AnyType" to "JsonElement"))
    importMappings.set(mapOf("JsonElement" to "kotlinx.serialization.json.JsonElement"))
    generateApiTests.set(false)
    generateModelTests.set(false)
    generateApiDocumentation.set(false)
    generateModelDocumentation.set(false)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions.jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    sourceSets.main { kotlin.srcDir(generated.map { it.dir("src/main/kotlin") }) }
}

tasks.openApiGenerate { dependsOn(trimSpec) }
tasks.compileKotlin { dependsOn(tasks.openApiGenerate) }

dependencies {
    api(libs.okhttp)
    api(libs.serialization.json)
}
