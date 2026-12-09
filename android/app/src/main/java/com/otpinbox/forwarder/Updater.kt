package com.otpinbox.forwarder

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.widget.Toast
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

/**
 * In-app updates. Every GitHub build publishes version.json next to the APK; when it lists a newer build,
 * the app offers to update, downloads the APK and hands it to Android's installer. Because every build is
 * signed with the same key, the app's data — sign-in, server address, phone pairing — is kept.
 */
object Updater {
    private const val RELEASES = "https://github.com/heythedev/omgggg/releases/latest/download/"

    // Each build updates to its own kind: the company build to the company build, and so on.
    private fun versionUrl(c: Context) = RELEASES + if (Status.isCompanyBuild(c)) "version-company.json" else "version.json"

    class Release(val code: Int, val name: String, val url: String, val notes: String)

    @Suppress("DEPRECATION")
    fun installedCode(c: Context): Int = c.packageManager.getPackageInfo(c.packageName, 0).versionCode

    fun installedName(c: Context): String = c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: ""

    /** The newest published build, or null when it isn't newer than this one (or can't be checked). Blocking. */
    fun newerRelease(c: Context): Release? = try {
        val conn = URL(versionUrl(c)).openConnection() as HttpURLConnection
        conn.connectTimeout = 10_000
        conn.readTimeout = 10_000
        val json = try { JSONObject(conn.inputStream.bufferedReader().use { it.readText() }) } finally { conn.disconnect() }
        val release = Release(json.getInt("versionCode"), json.optString("versionName"), json.getString("url"), json.optString("notes"))
        if (release.code > installedCode(c)) release else null
    } catch (e: Exception) {
        null
    }

    /** Downloads the APK into an install session and asks Android to install it. Blocking; call off the main thread. */
    fun downloadAndInstall(c: Context, release: Release, progress: (Int) -> Unit) {
        val installer = c.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL)
        if (Build.VERSION.SDK_INT >= 26) params.setAppPackageName(c.packageName)
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            val conn = URL(release.url).openConnection() as HttpURLConnection
            conn.connectTimeout = 15_000
            conn.readTimeout = 30_000
            try {
                val total = conn.contentLengthLong
                conn.inputStream.use { input ->
                    session.openWrite("otp-inbox.apk", 0, if (total > 0) total else -1).use { out ->
                        val buf = ByteArray(64 * 1024)
                        var done = 0L
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            if (total > 0) progress((done * 100 / total).toInt())
                        }
                        session.fsync(out)
                    }
                }
            } finally {
                conn.disconnect()
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val status = PendingIntent.getBroadcast(c, sessionId, Intent(c, InstallResultReceiver::class.java), flags)
            session.commit(status.intentSender)
        }
    }
}

/** Android reports the install result here; it usually first asks the user to confirm the update. */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirm = intent.getParcelableExtra<Intent>(Intent.EXTRA_INTENT) ?: return
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(confirm)
            }
            PackageInstaller.STATUS_SUCCESS -> Unit // Android restarts the updated app.
            else -> {
                val why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE) ?: "unknown error"
                Toast.makeText(context, "Update not installed: $why", Toast.LENGTH_LONG).show()
            }
        }
    }
}
