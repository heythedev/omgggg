package com.otpinbox.forwarder

import android.annotation.SuppressLint
import android.app.Activity
import android.app.role.RoleManager
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import org.json.JSONObject

/**
 * "Company phone" setup. Not paired: enter server + pairing code. Paired: a checklist of the
 * permissions the app needs, so whoever sets up the phone can see at a glance what's missing.
 */
class PhoneSetupActivity : Activity() {
    private lateinit var root: LinearLayout

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(32))
        }
        setContentView(ScrollView(this).apply { addView(root) })
        setTitle("Company phone")
        // On a company phone this screen is the app's home; elsewhere it is opened from the inbox menu.
        actionBar?.setDisplayHomeAsUpEnabled(Prefs.wantsInbox(this))
    }

    override fun onNavigateUp(): Boolean {
        finish()
        return true
    }

    override fun onResume() {
        super.onResume()
        render()
        if (Prefs.isPaired(this)) {
            SyncJob.schedulePeriodic(this)
            // Report fresh permission status so the admin page is up to date right away.
            Thread {
                try { Api.heartbeat(this) } catch (e: Api.HttpError) {
                    if (e.code == 401) { Prefs.markDisconnected(this); runOnUiThread { render() } }
                } catch (e: Exception) {
                    // Offline: the periodic job will report in later.
                }
                Outbox.flush(this)
            }.start()
        }
    }

    private fun render() {
        root.removeAllViews()
        if (Prefs.isPaired(this)) renderPaired() else renderPairing()
    }

    // ---------- not paired ----------

    private fun renderPairing() {
        title("Use this phone as a company phone")
        if (Prefs.wasDisconnected(this)) {
            note("This phone was disconnected by an admin. Ask them for a new pairing code.", warn = true)
        }
        text("Only do this on the company phones that receive the OTPs. It forwards their SMS and WhatsApp codes to the team.")
        text("An admin creates the pairing code in OTP Inbox: ⚙ Manage → Phones → Add phone.")

        val server = input("Server address, e.g. https://otp.yourcompany.com", InputType.TYPE_TEXT_VARIATION_URI)
        server.setText(Prefs.server(this).ifEmpty { Prefs.DEFAULT_SERVER })
        val code = input("Pairing code, e.g. ABCD-1234",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS)
        val error = text("").apply { setTextColor(Color.parseColor("#DC2626")) }

        button("Connect") { btn ->
            val s = server.text.toString().trim()
            val c = code.text.toString().trim()
            if (s.isEmpty() || c.isEmpty()) { error.text = "Enter both the server address and the pairing code."; return@button }
            btn.isEnabled = false
            error.text = "Connecting…"
            Thread {
                try {
                    val res = Api.pair(s, c)
                    val name = res.optJSONObject("phone")?.optString("name") ?: ""
                    Prefs.savePairing(this, Api.baseUrl(s), res.getString("token"), name)
                    // A paired phone is a company phone: it opens to this status screen, not a login.
                    Prefs.setWantsInbox(this, false)
                    runOnUiThread { render() }
                } catch (e: Exception) {
                    runOnUiThread {
                        btn.isEnabled = true
                        error.text = if (e is Api.HttpError) e.message else "Couldn't reach the server. Check the address and the internet connection."
                    }
                }
            }.start()
        }
    }

    // ---------- paired ----------

    private fun renderPaired() {
        title("✓ Forwarding as ${Prefs.phoneName(this)}")
        text(Prefs.server(this)).apply { setTextColor(Color.GRAY) }
        val ago = { ts: Long -> if (ts == 0L) "not yet" else android.text.format.DateUtils.getRelativeTimeSpanString(ts).toString() }
        note("Last SMS forwarded: ${ago(Prefs.lastForwarded(this, "sms"))}\nLast WhatsApp code forwarded: ${ago(Prefs.lastForwarded(this, "whatsapp"))}")
        text("Turn on everything below. Then leave this phone on, charging and connected to the internet.")

        val notif = Status.notificationAccess(this)
        val battery = Status.batteryUnrestricted(this)

        step(notif, "Read SMS and WhatsApp codes", "Allow notification access for “OTP Inbox”. Keep notifications on for the Messages app.", "Open settings") {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        val codes = Status.codesVisible(this)
        if (codes != true) {
            if (Status.isHomeApp(this)) {
                step(null, "Let the app see codes (Android 15)", "OTP Inbox is the home screen now. Restart the phone once so Android picks this up.", null)
            } else {
                step(codes, "Let the app see codes (Android 15)", "Android hides codes (“Sensitive notification content hidden”) from every app except the home screen. Tap Set and choose OTP Inbox. The phone's apps stay one tap away.", "Set") {
                    becomeHomeScreen()
                }
            }
            text("Or keep the phone's own home screen and allow it once from a computer (USB debugging on):\n${Status.FIX_COMMAND}").apply {
                textSize = 12f
                setTextColor(Color.GRAY)
                setTextIsSelectable(true)
            }
        }
        if (Status.isXiaomi() && !battery) {
            // Xiaomi's own battery saver overrides Android's setting and isn't visible to apps,
            // so this can only be checked by eye ("•"), never shown as ✓.
            step(null, "Battery saver: No restrictions", "Xiaomi doesn't let apps check this. Tap Open, then Battery saver → “No restrictions”.", "Open") {
                openXiaomiBatterySettings()
            }
        } else {
            step(battery, "Run in the background", "Stops Android from pausing the app to save battery.", "Allow") {
                askBatteryExemption()
            }
        }
        if (Status.isXiaomi()) {
            step(null, "Xiaomi: turn on Autostart", "Xiaomi, Redmi and POCO stop apps in the background unless Autostart is on.", "Open") {
                openAutostartSettings()
            }
        }

        if (!notif) {
            note("If Android says “Restricted setting”: tap below, then ⋮ (top right) → “Allow restricted settings”, and try again.")
            button("Open app info", primary = false) {
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
        }

        spacer()
        root.addView(Switch(this).apply {
            text = "Forward all WhatsApp messages (not only codes)"
            isChecked = Prefs.forwardAllWhatsApp(this@PhoneSetupActivity)
            setOnCheckedChangeListener { _, on -> Prefs.setForwardAllWhatsApp(this@PhoneSetupActivity, on) }
            setPadding(0, dp(8), 0, dp(8))
        })

        val queued = Outbox.size(this)
        if (queued > 0) note("$queued message(s) waiting to be sent. They go out automatically when the internet is back.")

        spacer()
        val result = text("")
        button("Send a test message", primary = false) {
            result.text = "Sending…"
            Outbox.enqueueAndSend(this, JSONObject()
                .put("source", "sms")
                .put("from", "OTP Inbox test")
                .put("text", "Test from ${Prefs.phoneName(this)}: this phone is connected.")) {
                val left = Outbox.size(this)
                runOnUiThread { result.text = if (left == 0) "✓ Sent. Check OTP Inbox on a computer." else "Not sent yet. Check the internet connection." }
            }
        }
        button("Open the inbox on this phone (needs a login)", primary = false) {
            Prefs.setWantsInbox(this, true)
            startActivity(Intent(this, MainActivity::class.java))
            finish()
        }
        text("App version ${Updater.installedName(this)}").apply { setTextColor(Color.GRAY); textSize = 13f }
        button("Disconnect this phone", primary = false) {
            Prefs.unpair(this)
            Prefs.setWantsInbox(this, false)
            render()
        }
    }

    // ---------- permissions ----------

    /** Switches on the home screen (off by default, so it never shows up on employees' own phones) and asks for the role. */
    private fun becomeHomeScreen() {
        packageManager.setComponentEnabledSetting(ComponentName(this, HomeActivity::class.java),
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED, PackageManager.DONT_KILL_APP)
        val ask = if (Build.VERSION.SDK_INT >= 29) getSystemService(RoleManager::class.java).createRequestRoleIntent(RoleManager.ROLE_HOME) else null
        try {
            if (ask != null) startActivityForResult(ask, REQUEST_HOME) else openHomeSettings()
        } catch (e: Exception) {
            openHomeSettings()
        }
    }

    // Some phones (Xiaomi among them) skip the dialog; their "Default apps → Home screen" page works instead.
    private fun openHomeSettings() {
        try {
            startActivity(Intent(Settings.ACTION_HOME_SETTINGS))
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_SETTINGS))
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQUEST_HOME && resultCode != RESULT_OK && !Status.isHomeApp(this)) openHomeSettings()
    }

    private fun openAutostartSettings() {
        val miui = Intent().setClassName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity")
        try {
            startActivity(miui)
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        }
    }

    @SuppressLint("BatteryLife")
    /** Xiaomi's per-app battery saver page; falls back to the app's info page. */
    private fun openXiaomiBatterySettings() {
        val miui = Intent("miui.intent.action.HIDDEN_APPS_CONFIG_ACTIVITY")
            .putExtra("package_name", packageName)
            .putExtra("package_label", "OTP Inbox")
        try {
            startActivity(miui)
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        }
    }

    private fun askBatteryExemption() {
        try {
            startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        render()
    }

    // ---------- tiny view helpers ----------

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun title(s: String) = TextView(this).apply {
        text = s
        textSize = 22f
        setTypeface(typeface, Typeface.BOLD)
        setPadding(0, 0, 0, dp(8))
        root.addView(this)
    }

    private fun text(s: String) = TextView(this).apply {
        text = s
        textSize = 15f
        setPadding(0, dp(4), 0, dp(8))
        root.addView(this)
    }

    private fun note(s: String, warn: Boolean = false) = TextView(this).apply {
        text = s
        textSize = 14f
        setPadding(dp(12), dp(10), dp(12), dp(10))
        background = GradientDrawable().apply {
            cornerRadius = dp(8).toFloat()
            setColor(Color.parseColor(if (warn) "#FEE2E2" else "#FEF3C7"))
        }
        root.addView(this, LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(6), 0, dp(6)) })
    }

    private fun input(hint: String, type: Int) = EditText(this).apply {
        this.hint = hint
        inputType = type
        setSingleLine()
        root.addView(this, LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(6), 0, dp(6)) })
    }

    private fun button(label: String, primary: Boolean = true, onClick: (Button) -> Unit) = Button(this).apply {
        text = label
        isAllCaps = false
        if (primary) {
            setTextColor(Color.WHITE)
            background = GradientDrawable().apply { cornerRadius = dp(8).toFloat(); setColor(Color.parseColor("#2563EB")) }
        }
        setOnClickListener { onClick(this) }
        root.addView(this, LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(6), 0, dp(6)) })
    }

    private fun spacer() = root.addView(View(this), LinearLayout.LayoutParams(-1, dp(12)))

    companion object {
        private const val REQUEST_HOME = 7
    }

    /**
     * One checklist row: ✓ done, ✗ not done, or • (done = null) when Android can't tell us, so the person
     * checks it themselves. Shows a button unless it's done.
     */
    private fun step(done: Boolean?, label: String, help: String, action: String?, onClick: () -> Unit = {}) {
        val (icon, iconColor, bg) = when (done) {
            true -> Triple("✓", "#15803D", "#DCFCE7")
            false -> Triple("✗", "#DC2626", "#F3F4F6")
            null -> Triple("•", "#B45309", "#FFF6E5")
        }
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(10), dp(12), dp(10))
            background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(Color.parseColor(bg))
            }
        }
        row.addView(TextView(this).apply {
            text = icon
            textSize = 20f
            setTextColor(Color.parseColor(iconColor))
            setPadding(0, 0, dp(12), 0)
        })
        row.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(context).apply { text = label; textSize = 16f; setTypeface(typeface, Typeface.BOLD) })
            addView(TextView(context).apply { text = help; textSize = 13f; setTextColor(Color.DKGRAY) })
        }, LinearLayout.LayoutParams(0, -2, 1f))
        if (done != true && action != null) row.addView(Button(this).apply {
            text = action
            isAllCaps = false
            setOnClickListener { onClick() }
        })
        root.addView(row, LinearLayout.LayoutParams(-1, -2).apply { setMargins(0, dp(6), 0, dp(6)) })
    }
}
