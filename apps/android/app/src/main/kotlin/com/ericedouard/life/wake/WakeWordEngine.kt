package com.ericedouard.life.wake

import ai.onnxruntime.OnnxJavaType
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.system.Os
import java.io.File
import java.nio.FloatBuffer
import java.nio.LongBuffer
import java.util.Arrays

/** One streaming wake-word session over 16 kHz mono Int16 PCM; callers must invoke on a single thread. */
interface WakeWordSession : AutoCloseable {
    /** Feeds arbitrary-length 16 kHz mono Int16 PCM and returns the highest score across completed 80 ms frames (0 if buffered < 1,280 samples). */
    fun predict(pcm: ShortArray): Float

    /** Clears buffered samples and resets all streaming state tensors to zero. */
    fun reset()
}

fun interface WakeWordEngineFactory {
    fun open(modelFile: File): WakeWordSession
}

/** Converts Int16 PCM into normalized Float32 in `[-1.0, 1.0]` expected by `livekit-wakeword` ONNX graphs (`mel_offset = 9.0, mel_scale = 6.0`). */
internal fun normalizePcm16(pcm: ShortArray, offset: Int, count: Int, out: FloatArray) {
    for (i in 0 until count) {
        out[i] = pcm[offset + i] / 32_768f
    }
}

private const val CHUNK_INPUT = "chunk"
private const val SCORE_OUTPUT = "score"

/**
 * ONNX Runtime CPU wake-word engine matching iOS `LiveKitWakeWord` 2.2.0 (`onnxruntime-android:1.24.2`).
 * - Disables telemetry before `OrtEnvironment` initialization (`ORT_DISABLE_TELEMETRY=1` + `setTelemetry(false)`).
 * - Binary audit of `onnxruntime-android-1.24.2.aar` confirmed zero telemetry/1DS endpoints in `libonnxruntime.so`.
 * - Dynamically discovers every streaming state pair (`<name>` -> `<name>_out`) so any `livekit-wakeword` checkpoint works without hardcoded shapes.
 * - Never touches GPU/NNAPI or the phone's microphone.
 */
object OnnxWakeWordEngine : WakeWordEngineFactory {
    private val env: OrtEnvironment by lazy {
        // Set before native library loads as defense-in-depth (matches retrain-wake-model.py).
        try {
            Os.setenv("ORT_DISABLE_TELEMETRY", "1", true)
        } catch (_: RuntimeException) {
            // Unavailable on pure JVM host tests.
        } catch (_: LinkageError) {
            // Stub android.jar on JVM unit tests.
        }
        OrtEnvironment.getEnvironment().also { environment ->
            runCatching { environment.setTelemetry(false) }
        }
    }

    override fun open(modelFile: File): WakeWordSession {
        val options = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(1)
            setInterOpNumThreads(1)
            setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
            addCPU(false)
        }
        val session = try {
            env.createSession(modelFile.absolutePath, options)
        } finally {
            options.close()
        }
        return try {
            OnnxWakeWordSession(env, session)
        } catch (e: Throwable) {
            session.close()
            throw e
        }
    }
}

private class OnnxWakeWordSession(
    private val env: OrtEnvironment,
    private val session: OrtSession,
) : WakeWordSession {
    private sealed class StateBuffer(val inputName: String, val outputName: String, val shape: LongArray) {
        abstract fun createTensor(env: OrtEnvironment): OnnxTensor
        abstract fun copyFrom(tensor: OnnxTensor)
        abstract fun clear()

        class FloatState(name: String, outName: String, shape: LongArray, val data: FloatArray) :
            StateBuffer(name, outName, shape) {
            override fun createTensor(env: OrtEnvironment): OnnxTensor =
                OnnxTensor.createTensor(env, FloatBuffer.wrap(data), shape)

            override fun copyFrom(tensor: OnnxTensor) {
                val buf = tensor.floatBuffer
                buf.rewind()
                buf.get(data)
            }

            override fun clear() {
                Arrays.fill(data, 0f)
            }
        }

        class LongState(name: String, outName: String, shape: LongArray, val data: LongArray) :
            StateBuffer(name, outName, shape) {
            override fun createTensor(env: OrtEnvironment): OnnxTensor =
                OnnxTensor.createTensor(env, LongBuffer.wrap(data), shape)

            override fun copyFrom(tensor: OnnxTensor) {
                val buf = tensor.longBuffer
                buf.rewind()
                buf.get(data)
            }

            override fun clear() {
                Arrays.fill(data, 0L)
            }
        }
    }

    private val chunkShape = longArrayOf(1L, WakeModelConstants.CHUNK_SAMPLES.toLong())
    private val chunkFloats = FloatArray(WakeModelConstants.CHUNK_SAMPLES)
    private val pending = ShortArray(WakeModelConstants.CHUNK_SAMPLES)
    private var pendingCount = 0

    private val states: List<StateBuffer>
    private val outputs: Set<String>

    init {
        val outputNames = session.outputNames
        require(CHUNK_INPUT in session.inputNames) { "Wake model missing '$CHUNK_INPUT' input" }
        require(SCORE_OUTPUT in outputNames) { "Wake model missing '$SCORE_OUTPUT' output" }
        val discovered = mutableListOf<StateBuffer>()
        for ((name, nodeInfo) in session.inputInfo) {
            if (name == CHUNK_INPUT) continue
            val info = nodeInfo.info as? TensorInfo
                ?: throw IllegalArgumentException("Wake model input '$name' is not a tensor")
            val outName = "${name}_out"
            require(outName in outputNames) { "Wake model missing state output '$outName'" }
            val shape = info.shape.map { if (it > 0L) it else 1L }.toLongArray()
            val count = shape.fold(1L) { acc, d -> Math.multiplyExact(acc, d) }.toInt()
            discovered += when (info.type) {
                OnnxJavaType.FLOAT -> StateBuffer.FloatState(name, outName, shape, FloatArray(count))
                OnnxJavaType.INT64 -> StateBuffer.LongState(name, outName, shape, LongArray(count))
                else -> throw IllegalArgumentException("Unsupported wake state type ${info.type} for '$name'")
            }
        }
        states = discovered
        outputs = (listOf(SCORE_OUTPUT) + states.map { it.outputName }).toSet()
    }

    override fun predict(pcm: ShortArray): Float {
        var offset = 0
        var maxScore = 0f
        while (offset < pcm.size) {
            val need = WakeModelConstants.CHUNK_SAMPLES - pendingCount
            val take = minOf(need, pcm.size - offset)
            System.arraycopy(pcm, offset, pending, pendingCount, take)
            pendingCount += take
            offset += take
            if (pendingCount == WakeModelConstants.CHUNK_SAMPLES) {
                normalizePcm16(pending, 0, WakeModelConstants.CHUNK_SAMPLES, chunkFloats)
                pendingCount = 0
                val score = step()
                if (score > maxScore) maxScore = score
            }
        }
        return maxScore
    }

    private fun step(): Float {
        val feeds = HashMap<String, OnnxTensor>(states.size + 1)
        try {
            feeds[CHUNK_INPUT] = OnnxTensor.createTensor(env, FloatBuffer.wrap(chunkFloats), chunkShape)
            for (state in states) {
                feeds[state.inputName] = state.createTensor(env)
            }
            session.run(feeds, outputs).use { result ->
                val scoreTensor = result.get(SCORE_OUTPUT).orElseThrow() as OnnxTensor
                val scoreBuf = scoreTensor.floatBuffer
                scoreBuf.rewind()
                val score = scoreBuf.get(0)
                for (state in states) {
                    val outTensor = result.get(state.outputName).orElseThrow() as OnnxTensor
                    state.copyFrom(outTensor)
                }
                return if (score.isFinite()) score else 0f
            }
        } finally {
            for (tensor in feeds.values) tensor.close()
        }
    }

    override fun reset() {
        pendingCount = 0
        Arrays.fill(pending, 0.toShort())
        for (state in states) state.clear()
    }

    override fun close() {
        session.close()
    }
}
