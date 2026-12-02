package com.otpinbox.forwarder

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Messages waiting to be sent. They are written to disk first, so nothing is lost
 * when the phone is offline or the app is killed; SyncJob retries later.
 */
object Outbox {
    private val lock = Any()
    private val flushing = AtomicBoolean(false)
    private const val MAX_QUEUED = 500

    private fun file(c: Context) = File(c.filesDir, "outbox.json")

    private fun read(c: Context): JSONArray = try {
        JSONArray(file(c).readText())
    } catch (e: Exception) {
        JSONArray()
    }

    private fun write(c: Context, arr: JSONArray) {
        val tmp = File(c.filesDir, "outbox.json.tmp")
        tmp.writeText(arr.toString())
        tmp.renameTo(file(c))
    }

    fun add(c: Context, msg: JSONObject) = synchronized(lock) {
        val arr = read(c)
        arr.put(msg.put("time", System.currentTimeMillis()))
        val start = maxOf(0, arr.length() - MAX_QUEUED)
        write(c, if (start == 0) arr else JSONArray((start until arr.length()).map { arr.get(it) }))
    }

    fun size(c: Context): Int = synchronized(lock) { read(c).length() }

    /** Sends everything queued. Returns true when the queue is empty afterwards. */
    fun flush(c: Context): Boolean {
        if (!Prefs.isPaired(c)) return size(c) == 0
        if (!flushing.compareAndSet(false, true)) return false
        try {
            val batch = synchronized(lock) { read(c) }
            if (batch.length() == 0) return true
            try {
                Api.sendMessages(c, batch)
            } catch (e: Api.HttpError) {
                when (e.code) {
                    401 -> { Prefs.markDisconnected(c); return false }
                    408, 429 -> return false
                    // Other 4xx: the server will never accept this batch, so drop it rather than retry forever.
                    in 400..499 -> {}
                    else -> return false
                }
            } catch (e: Exception) {
                return false
            }
            // Remove only what we sent; messages that arrived meanwhile stay queued.
            synchronized(lock) {
                val now = read(c)
                val rest = JSONArray()
                for (i in batch.length() until now.length()) rest.put(now.get(i))
                write(c, rest)
                return rest.length() == 0
            }
        } finally {
            flushing.set(false)
        }
    }

    /** Queue a message and try to send it right away on a background thread. */
    fun enqueueAndSend(c: Context, msg: JSONObject, onDone: (() -> Unit)? = null) {
        val app = c.applicationContext
        add(app, msg)
        Thread {
            try {
                if (!flush(app)) SyncJob.scheduleRetry(app)
            } finally {
                onDone?.invoke()
            }
        }.start()
    }
}
