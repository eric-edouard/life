# iroh's Kotlin half finds its native half by name, through JNA, which reads these classes, fields and callbacks itself.
# Neither ships rules of its own. kotlinx.serialization, coroutines, OkHttp and Compose do.
-keep class computer.iroh.** { *; }
-keep class com.sun.jna.** { *; }
-keepattributes RuntimeVisibleAnnotations,Signature,InnerClasses,EnclosingMethod
# JNA's desktop windows, which Android does not have.
-dontwarn java.awt.**
# ONNX Runtime JNI callbacks reach these classes by name.
-keep class ai.onnxruntime.** { *; }
# Nordic mcumgr-core deserializes SMP CBOR responses via Jackson reflection and ships no consumer rules.
-keep class no.nordicsemi.android.mcumgr.response.** { *; }
-keepclassmembers class * {
    @com.fasterxml.jackson.annotation.* *;
}
-keepattributes *Annotation*,Signature,InnerClasses
# A crash names the lines of Life's own code; the names are public in this repository.
-keepattributes SourceFile,LineNumberTable
