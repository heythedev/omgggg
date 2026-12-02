package com.otpinbox.forwarder

import android.content.Context
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/** Talks to the OTP Inbox server. All calls block, so run them off the main thread. */
object Api {
    class HttpError(val code: Int, message: String) : Exception(message)

    fun baseUrl(server: String): String {
        val s = server.trim().trimEnd('/')
        return if (s.startsWith("http://") || s.startsWith("https://")) s else "https://$s"
    }

    private fun post(url: String, body: JSONObject, token: String? = null): JSONObject {
        val conn = URL(url).openConnection() as HttpURLConnection
        try {
            conn.requestMethod = "POST"
            conn.connectTimeout = 15_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            if (token != null) conn.setRequestProperty("Authorization", "Bearer $token")
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }

            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.bufferedReader()?.use { it.readText() } ?: ""
            val json = try { JSONObject(text) } catch (e: Exception) { JSONObject() }
            if (code !in 200..299) throw HttpError(code, json.optString("error", "Server error ($code)"))
            return json
        } finally {
            conn.disconnect()
        }
    }

    fun pair(server: String, code: String): JSONObject =
        post("${baseUrl(server)}/api/device/pair", JSONObject()
            .put("code", code)
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}"))

    fun sendMessages(c: Context, messages: JSONArray): JSONObject =
        post("${baseUrl(Prefs.server(c))}/api/device/messages", JSONObject().put("messages", messages), Prefs.token(c))

    fun heartbeat(c: Context): JSONObject =
        post("${baseUrl(Prefs.server(c))}/api/device/heartbeat", Status.collect(c), Prefs.token(c))
}
