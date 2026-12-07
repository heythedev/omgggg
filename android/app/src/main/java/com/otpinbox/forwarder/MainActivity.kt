package com.otpinbox.forwarder

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.os.Build
import android.provider.Settings
import android.widget.ProgressBar
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebChromeClient
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/**
 * One app for everyone. Team members sign in here and read the codes (the OTP Inbox web app,
 * shown inside the app). On the company phones, "Company phone setup" in the menu also turns on
 * forwarding of that phone's SMS and WhatsApp codes.
 */
class MainActivity : Activity() {
    private var web: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val night = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        window.statusBarColor = Color.parseColor(if (night) "#0A0D14" else "#F5F7FB")
        window.navigationBarColor = window.statusBarColor
        @Suppress("DEPRECATION")
        if (!night) window.decorView.systemUiVisibility = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        when {
            // Company phones only forward messages: their home screen is the forwarding status, no login.
            Prefs.isPaired(this) && !Prefs.wantsInbox(this) -> {
                startActivity(Intent(this, PhoneSetupActivity::class.java))
                finish()
            }
            Prefs.server(this).isEmpty() || !Prefs.wantsInbox(this) -> showServerForm()
            else -> showInbox()
        }
    }

    override fun onResume() {
        super.onResume()
        // Keep the company-phone heartbeat going whenever the app is opened.
        if (Prefs.isPaired(this)) SyncJob.schedulePeriodic(this)
        checkForUpdate()
    }

    // ---------- updates ----------

    private var lastUpdateCheck = 0L
    private var updateDialogShown = false

    private fun checkForUpdate() {
        if (updateDialogShown || System.currentTimeMillis() - lastUpdateCheck < 30 * 60 * 1000L) return
        lastUpdateCheck = System.currentTimeMillis()
        Thread {
            val release = Updater.newerRelease(this) ?: return@Thread
            runOnUiThread { if (!isFinishing) offerUpdate(release) }
        }.start()
    }

    private fun offerUpdate(release: Updater.Release) {
        updateDialogShown = true
        AlertDialog.Builder(this)
            .setTitle("Update available")
            .setMessage("OTP Inbox ${release.name} is ready (you have ${Updater.installedName(this)}).\n\n" +
                (if (release.notes.isNotBlank()) release.notes + "\n\n" else "") +
                "You stay signed in, and company phones stay connected.")
            .setPositiveButton("Update now") { _, _ -> startUpdate(release) }
            .setNegativeButton("Later") { _, _ -> updateDialogShown = false }
            .setCancelable(false)
            .show()
    }

    private fun startUpdate(release: Updater.Release) {
        // Android asks once whether OTP Inbox may install updates.
        if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
            AlertDialog.Builder(this)
                .setTitle("Allow updates")
                .setMessage("On the next screen, turn on “Allow from this source”, then come back and tap Update now again.")
                .setPositiveButton("Open settings") { _, _ ->
                    updateDialogShown = false
                    lastUpdateCheck = 0
                    startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                }
                .setNegativeButton("Cancel") { _, _ -> updateDialogShown = false }
                .show()
            return
        }
        val bar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply { max = 100 }
        val dp = resources.displayMetrics.density
        val box = LinearLayout(this).apply {
            setPadding((24 * dp).toInt(), (16 * dp).toInt(), (24 * dp).toInt(), 0)
            addView(bar, LinearLayout.LayoutParams(-1, -2))
        }
        val dialog = AlertDialog.Builder(this).setTitle("Downloading update…").setView(box).setCancelable(false).show()
        Thread {
            try {
                Updater.downloadAndInstall(this, release) { pct -> runOnUiThread { bar.progress = pct } }
                runOnUiThread { dialog.dismiss() }
            } catch (e: Exception) {
                runOnUiThread {
                    dialog.dismiss()
                    updateDialogShown = false
                    AlertDialog.Builder(this).setTitle("Update failed")
                        .setMessage("Couldn't download the update. Check the internet connection and try again.\n\n${e.message ?: ""}")
                        .setPositiveButton("OK", null).show()
                }
            }
        }.start()
    }

    // ---------- first start: which server? ----------

    private fun showServerForm() {
        web = null
        val dp = resources.displayMetrics.density
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((20 * dp).toInt(), (24 * dp).toInt(), (20 * dp).toInt(), (24 * dp).toInt())
        }
        root.addView(TextView(this).apply {
            text = "Welcome to OTP Inbox"
            textSize = 22f
            setTypeface(typeface, Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = "How will this phone be used?"
            textSize = 16f
            setPadding(0, (8 * dp).toInt(), 0, (12 * dp).toInt())
        })
        val input = EditText(this).apply {
            hint = "Server address"
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
            setText(Prefs.server(this@MainActivity).ifEmpty { Prefs.DEFAULT_SERVER })
        }
        val error = TextView(this).apply { setTextColor(Color.parseColor("#DC2626")) }
        fun server(): String? {
            val s = input.text.toString().trim()
            if (s.isEmpty()) { error.text = "Enter the server address first."; return null }
            return Api.baseUrl(s)
        }
        // Two clear choices, each a big card-like button with a one-line explanation.
        fun choice(title: String, help: String, primary: Boolean, onClick: () -> Unit) {
            root.addView(Button(this).apply {
                text = "$title\n$help"
                isAllCaps = false
                textSize = 15f
                gravity = android.view.Gravity.START or android.view.Gravity.CENTER_VERTICAL
                setPadding((18 * dp).toInt(), (16 * dp).toInt(), (18 * dp).toInt(), (16 * dp).toInt())
                setTextColor(if (primary) Color.WHITE else Color.parseColor("#0E1525"))
                background = GradientDrawable().apply {
                    cornerRadius = 14 * dp
                    setColor(Color.parseColor(if (primary) "#2563EB" else "#FFFFFF"))
                    if (!primary) setStroke((1 * dp).toInt(), Color.parseColor("#CFD6E3"))
                }
                setOnClickListener { onClick() }
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = (10 * dp).toInt() })
        }
        choice("📱  This is a company phone", "It receives the OTPs. Forward its SMS and WhatsApp codes to the team. No login needed, just a pairing code from your admin.", true) {
            server()?.let { s ->
                Prefs.setServer(this, s)
                Prefs.setWantsInbox(this, false)
                startActivity(Intent(this, PhoneSetupActivity::class.java))
                finish()
            }
        }
        choice("👤  I want to see the codes", "Sign in with your own account to read the codes from all company phones.", false) {
            server()?.let { s ->
                Prefs.setServer(this, s)
                Prefs.setWantsInbox(this, true)
                showInbox()
            }
        }
        root.addView(error)
        root.addView(TextView(this).apply {
            text = "Server address"
            textSize = 13f
            setTextColor(Color.GRAY)
            setPadding(0, (24 * dp).toInt(), 0, 0)
        })
        root.addView(input)
        setContentView(ScrollView(this).apply { addView(root) })
    }

    // ---------- the inbox ----------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showInbox() {
        val server = Prefs.server(this)
        val host = Uri.parse(server).host
        CookieManager.getInstance().setAcceptCookie(true)
        val view = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            // Without a WebChromeClient, WebView silently answers every confirm()/prompt() with "cancel",
            // which would break "Copy anyway?", Delete, Re-pair and Reset password.
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                // Stay inside the app for OTP Inbox pages; open anything else in the browser.
                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.host == host && !request.url.path.orEmpty().endsWith(".apk")) return false
                    openInBrowser(request.url)
                    return true
                }

                override fun onReceivedError(v: WebView, request: WebResourceRequest, error: android.webkit.WebResourceError) {
                    if (request.isForMainFrame) {
                        v.loadData(offlinePage(), "text/html", "utf-8")
                    }
                }
            }
            setDownloadListener { url, _, _, _, _ -> openInBrowser(Uri.parse(url)) }
            // Lets the web app's account menu offer "Company phone setup" and "Change server address".
            addJavascriptInterface(Bridge(), "OtpInboxAndroid")
        }
        web = view
        setContentView(view)
        view.loadUrl(server)
    }

    private fun offlinePage() = """
        <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
        <body style="font-family:system-ui,sans-serif;padding:48px 24px;text-align:center;color:#0e1525;background:#f5f7fb">
        <h2 style="margin:0 0 8px">Can't reach OTP Inbox</h2>
        <p style="color:#6b7690;margin:0 0 24px">Check the internet connection and try again.</p>
        <button onclick="OtpInboxAndroid.reload()" style="font:inherit;font-weight:600;border:0;border-radius:10px;padding:12px 22px;background:#2563eb;color:#fff">Try again</button>
        <p style="margin-top:24px"><a href="#" onclick="OtpInboxAndroid.changeServer();return false" style="color:#2563eb">Change server address</a></p>
        <p style="color:#9aa3b5;font-size:13px">${Prefs.server(this)}</p></body></html>
    """.trimIndent()

    private fun openInBrowser(uri: Uri) {
        try { startActivity(Intent(Intent.ACTION_VIEW, uri)) } catch (e: Exception) {}
    }

    @Deprecated("Still the simplest way to handle Back for a WebView on all Android versions")
    override fun onBackPressed() {
        val w = web
        if (w != null && w.canGoBack()) w.goBack() else super.onBackPressed()
    }

    // ---------- bridge for the web app ----------

    inner class Bridge {
        @JavascriptInterface
        fun openPhoneSetup() = runOnUiThread { startActivity(Intent(this@MainActivity, PhoneSetupActivity::class.java)) }

        @JavascriptInterface
        fun changeServer() = runOnUiThread { showServerForm() }

        @JavascriptInterface
        fun reload() = runOnUiThread { showInbox() }

        @JavascriptInterface
        fun appVersion(): String = Updater.installedName(this@MainActivity)

        @JavascriptInterface
        fun checkForUpdate() = runOnUiThread {
            lastUpdateCheck = 0
            updateDialogShown = false
            Thread {
                val release = Updater.newerRelease(this@MainActivity)
                runOnUiThread {
                    if (release != null) offerUpdate(release)
                    else android.widget.Toast.makeText(this@MainActivity, "You have the latest version (${Updater.installedName(this@MainActivity)})", android.widget.Toast.LENGTH_SHORT).show()
                }
            }.start()
        }

        @JavascriptInterface
        fun phoneName(): String = if (Prefs.isPaired(this@MainActivity)) Prefs.phoneName(this@MainActivity) else ""
    }
}
