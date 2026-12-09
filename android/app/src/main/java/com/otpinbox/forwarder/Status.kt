package com.otpinbox.forwarder

import android.Manifest
import android.app.AppOpsManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import org.json.JSONObject

/** What the admin sees about this phone: battery and whether the needed permissions are on. */
object Status {
    fun isXiaomi() = Build.MANUFACTURER.equals("Xiaomi", ignoreCase = true) ||
        Build.BRAND.lowercase() in setOf("xiaomi", "redmi", "poco")

    fun notificationAccess(c: Context): Boolean {
        val enabled = Settings.Secure.getString(c.contentResolver, "enabled_notification_listeners") ?: return false
        return enabled.contains(c.packageName)
    }

    fun batteryUnrestricted(c: Context): Boolean {
        val pm = c.getSystemService(PowerManager::class.java)
        return pm.isIgnoringBatteryOptimizations(c.packageName)
    }

    /**
     * Android 15+ hides codes in notifications ("Sensitive notification content hidden") from apps
     * that aren't trusted. Allowed once from a computer with adb; see FIX_COMMAND. null = can't tell.
     */
    fun codesVisible(c: Context): Boolean? {
        if (Build.VERSION.SDK_INT < 35) return true
        return try {
            val ops = c.getSystemService(AppOpsManager::class.java)
            ops.unsafeCheckOpNoThrow("android:receive_sensitive_notifications", Process.myUid(), c.packageName) ==
                AppOpsManager.MODE_ALLOWED
        } catch (e: Exception) {
            null
        }
    }

    /** The company build (see the "company" flavor) also reads SMS directly; the standard one doesn't ask to. */
    fun isCompanyBuild(c: Context): Boolean {
        @Suppress("DEPRECATION")
        val info = c.packageManager.getPackageInfo(c.packageName, PackageManager.GET_PERMISSIONS)
        return info.requestedPermissions?.contains(Manifest.permission.RECEIVE_SMS) == true
    }

    fun smsDirect(c: Context) = c.checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED

    /** Prefs.lastForwarded key for SMS that arrived directly, not from a notification. */
    const val SMS_DIRECT = "sms_direct"

    const val FIX_COMMAND = "adb shell appops set com.otpinbox.forwarder RECEIVE_SENSITIVE_NOTIFICATIONS allow"

    fun collect(c: Context): JSONObject {
        val battery = c.getSystemService(BatteryManager::class.java)
            .getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val version = c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: ""
        return JSONObject()
            .put("battery", battery)
            .put("sms", smsDirect(c) || notificationAccess(c))
            .put("smsDirect", smsDirect(c))
            .put("notifications", notificationAccess(c))
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("appVersion", version)
            .put("smsApp", android.provider.Telephony.Sms.getDefaultSmsPackage(c) ?: "")
            .put("codesVisible", codesVisible(c) ?: JSONObject.NULL)
    }
}
