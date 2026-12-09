package com.otpinbox.forwarder

import android.app.AppOpsManager
import android.app.role.RoleManager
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
     * that aren't trusted. The home screen app is trusted, so a company phone can make OTP Inbox its
     * home screen (see HomeActivity); or it's allowed once from a computer with adb (FIX_COMMAND).
     * null = can't tell.
     */
    fun codesVisible(c: Context): Boolean? {
        if (Build.VERSION.SDK_INT < 35) return true
        if (c.checkSelfPermission(SENSITIVE_PERMISSION) == PackageManager.PERMISSION_GRANTED) return true
        return try {
            val ops = c.getSystemService(AppOpsManager::class.java)
            ops.unsafeCheckOpNoThrow("android:receive_sensitive_notifications", Process.myUid(), c.packageName) ==
                AppOpsManager.MODE_ALLOWED
        } catch (e: Exception) {
            null
        }
    }

    fun isHomeApp(c: Context): Boolean =
        Build.VERSION.SDK_INT >= 29 && c.getSystemService(RoleManager::class.java).isRoleHeld(RoleManager.ROLE_HOME)

    private const val SENSITIVE_PERMISSION = "android.permission.RECEIVE_SENSITIVE_NOTIFICATIONS"
    const val FIX_COMMAND = "adb shell appops set com.otpinbox.forwarder RECEIVE_SENSITIVE_NOTIFICATIONS allow"

    fun collect(c: Context): JSONObject {
        val battery = c.getSystemService(BatteryManager::class.java)
            .getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)
        val version = c.packageManager.getPackageInfo(c.packageName, 0).versionName ?: ""
        return JSONObject()
            .put("battery", battery)
            .put("sms", notificationAccess(c))
            .put("notifications", notificationAccess(c))
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
            .put("appVersion", version)
            .put("smsApp", android.provider.Telephony.Sms.getDefaultSmsPackage(c) ?: "")
            .put("codesVisible", codesVisible(c) ?: JSONObject.NULL)
    }
}
