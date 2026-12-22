package com.aa.jm

import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.documentfile.provider.DocumentFile
import java.io.File

/**
 * Native side of the shell bridge exposed to the web layer as `window.JMShell`.
 *
 * Four responsibilities:
 *
 * 1. Keep the status/navigation bar icons in sync with the in-app theme.
 *    `tauri-plugin-edge-to-edge` derives them from the *system* night mode once,
 *    at plugin load, and exposes no command to change it later.
 *
 * 2. Handle the Android back gesture. Tauri's generated `TauriActivity` sets
 *    `handleBackNavigation = false` and registers no callback of its own, and
 *    since Android 15 predictive back is on by default — where the legacy
 *    `onKeyDown(KEYCODE_BACK)` route is not taken at all — an unhandled back
 *    press finishes the activity. Without the callback below, back drops the
 *    user out of the app from any page, the reader included.
 *
 * 3. Immersive reading: hide the system bars while a chapter is open, keep the
 *    screen awake, and optionally let the volume rocker turn pages.
 *
 * 4. Make "export to a directory of my choosing" work on Android. Anything
 *    outside the app's own folders is only writable through the Storage Access
 *    Framework, so the tree URI is captured with a system folder picker, its
 *    permission persisted, and files are streamed into it from a staged copy.
 *
 * The bridge is only reachable from the bundled frontend, which is the only
 * content this WebView loads.
 */
class MainActivity : TauriActivity() {
  private var locked: android.app.Dialog? = null
  private var verifying = false
  private var backupText: String? = null
  private val credential = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
    finishCheck(it.resultCode == RESULT_OK)
  }
  private val restoreFile = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
    if (uri != null) Thread {
      val text = runCatching {
        requireNotNull(contentResolver.openInputStream(uri)).bufferedReader().use { reader ->
          val buf = CharArray(8192)
          val out = StringBuilder()
          while (true) {
            val n = reader.read(buf)
            if (n < 0) break
            require(out.length + n <= 6 * 1024 * 1024)
            out.append(buf,0,n)
          }
          out.toString()
        }
      }.getOrNull()
      val json = org.json.JSONObject.quote(text ?: "")
      notifyJs("window.dispatchEvent(new CustomEvent('jm-import',{detail:$json}))")
    }.start()
  }
  private val backupFile = registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
    val text = backupText
    backupText = null
    if (uri != null && text != null) Thread {
      val ok = runCatching {
        requireNotNull(contentResolver.openOutputStream(uri, "wt")).bufferedWriter().use { it.write(text) }
      }.isSuccess
      notifyJs("window.dispatchEvent(new CustomEvent('jm-backup',{detail:$ok}))")
    }.start()
  }
  private fun privateWindow() {
    if (prefs().getBoolean("lock",false) || prefs().getBoolean("shield",false))
      window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    else window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
  }
  private fun cover() {
    if (locked != null || !prefs().getBoolean("lock",false) || isFinishing) return
    val dialog = android.app.Dialog(this, android.R.style.Theme_Material_NoActionBar_Fullscreen)
    dialog.setCancelable(false)
    dialog.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    val box = android.widget.LinearLayout(this).apply {
      orientation = android.widget.LinearLayout.VERTICAL
      gravity = android.view.Gravity.CENTER
      setBackgroundColor(android.graphics.Color.rgb(16,18,24))
    }
    box.addView(android.widget.TextView(this).apply {
      text = "JM  ·  已锁定"; textSize = 22f; setTextColor(android.graphics.Color.WHITE)
      setPadding(0,0,0,56)
    })
    box.addView(android.widget.Button(this).apply {
      text = "使用系统验证解锁"; setOnClickListener { authenticate() }
    })
    box.addView(android.widget.Button(this).apply {
      text = "退出"; setOnClickListener { finish() }
    })
    dialog.setContentView(box)
    locked = dialog
    dialog.show()
  }
  private fun finishCheck(success: Boolean) {
    verifying = false
    if (success && !isFinishing && !isDestroyed) {
      locked?.dismiss()
      locked = null
    }
  }
  @Suppress("DEPRECATION")
  private fun authenticate() {
    if (verifying || locked == null) return
    verifying = true
    try {
      if (android.os.Build.VERSION.SDK_INT >= 30) {
        val auth = android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG or
          android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
        android.hardware.biometrics.BiometricPrompt.Builder(this)
          .setTitle("解锁 JM").setAllowedAuthenticators(auth).build()
          .authenticate(android.os.CancellationSignal(), mainExecutor,
            object: android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
              override fun onAuthenticationSucceeded(result: android.hardware.biometrics.BiometricPrompt.AuthenticationResult) = finishCheck(true)
              override fun onAuthenticationError(code: Int, message: CharSequence) = finishCheck(false)
            })
      } else {
        val manager = getSystemService(android.app.KeyguardManager::class.java)
        credential.launch(requireNotNull(manager.createConfirmDeviceCredentialIntent("解锁 JM", null)))
      }
    } catch (_: Exception) { finishCheck(false) }
  }
  override fun onStart() {
    super.onStart()
    privateWindow()
    cover()
  }
  override fun onStop() {
    cover()
    super.onStop()
  }

  private var webViewRef: WebView? = null
  private var pickDirLauncher: ActivityResultLauncher<Uri?>? = null

  /** Set from JS while a page wants to answer the back gesture itself. */
  @Volatile private var backInterception = false

  /** Set from JS while the reader has claimed the volume rocker. */
  @Volatile private var volumeKeyPaging = false

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    onBackPressedDispatcher.addCallback(
      this,
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          val view = webViewRef
          if (view == null) {
            finish()
            return
          }
          if (!backInterception) {
            goBackOrFinish(view)
            return
          }
          // Let the page decide first: it may be closing a menu or a sheet, in
          // which case the WebView history must not move.
          view.evaluateJavascript(CONSUME_BACK_JS) { result ->
            if (result != "true") goBackOrFinish(view)
          }
        }
      },
    )

    pickDirLauncher =
      registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
          try {
            contentResolver.takePersistableUriPermission(
              uri,
              Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
            prefs().edit().putString(PREF_TREE_URI, uri.toString()).apply()
          } catch (e: Exception) {
            Log.w(TAG, "persist tree permission failed: $e")
          }
        }
        val arg = if (uri != null) "\"$uri\"" else "null"
        notifyJs("window.__jmShellOnDirPicked && window.__jmShellOnDirPicked($arg);")
      }
  }

  private fun goBackOrFinish(view: WebView) {
    if (view.canGoBack()) view.goBack() else finish()
  }

  /** Volume rocker as a page turn, while the reader has claimed it. */
  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (
      volumeKeyPaging &&
        (keyCode == KeyEvent.KEYCODE_VOLUME_UP || keyCode == KeyEvent.KEYCODE_VOLUME_DOWN)
    ) {
      val view = webViewRef
      if (view != null) {
        // Ignore auto-repeat: holding the key should not fly through a chapter.
        // (Android's KeyEvent has repeatCount, not a `repeat` flag.)
        if ((event?.repeatCount ?: 0) > 0) return true
        // Up = previous page, down = next page, as in every other reader.
        val delta = if (keyCode == KeyEvent.KEYCODE_VOLUME_UP) -1 else 1
        view.post {
          view.evaluateJavascript("window.__jmVolumeKey && window.__jmVolumeKey($delta)", null)
        }
        return true
      }
    }
    return super.onKeyDown(keyCode, event)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.addJavascriptInterface(ShellBridge(), "JMShell")
  }

  override fun onDestroy() {
    locked?.dismiss()
    locked = null
    webViewRef = null
    super.onDestroy()
  }

  private fun prefs(): SharedPreferences = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)

  private fun notifyJs(script: String) {
    val view = webViewRef ?: return
    view.post { view.evaluateJavascript(script, null) }
  }

  inner class ShellBridge {
    @JavascriptInterface
    fun privacyOption(key: String): Boolean =
      (key == "shield" || key == "lock") && prefs().getBoolean(key,false)

    @JavascriptInterface
    fun setPrivacyOption(key: String, value: Boolean): Boolean {
      if (key != "shield" && key != "lock") return false
      if (key == "lock" && value && !getSystemService(android.app.KeyguardManager::class.java).isDeviceSecure) return false
      if (key == "lock" && locked != null) return false
      prefs().edit().putBoolean(key,value).apply()
      runOnUiThread { privateWindow() }
      return true
    }

    @JavascriptInterface
    fun readBackup() {
      runOnUiThread { restoreFile.launch(arrayOf("application/json","text/plain","application/octet-stream")) }
    }

    @JavascriptInterface
    fun writeBackup(text: String) {
      runOnUiThread {
        backupText = text
        backupFile.launch("JM-backup.json")
      }
    }

    // ---- Theme -----------------------------------------------------------

    @JavascriptInterface
    fun setDarkSystemBars(dark: Boolean) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        // Light bars means dark icons. Same API the edge-to-edge plugin uses
        // once at startup from the system night mode.
        controller.isAppearanceLightStatusBars = !dark
        controller.isAppearanceLightNavigationBars = !dark
      }
    }

    // ---- Reading experience ---------------------------------------------

    /**
     * Hides both system bars for a full-bleed reader. The transient-bars
     * behaviour keeps them reachable with an edge swipe, and the edge-to-edge
     * plugin reports zero insets while they are hidden, so the safe-area
     * padding collapses with them.
     */
    @JavascriptInterface
    fun setImmersive(enabled: Boolean) {
      runOnUiThread {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior =
          WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (enabled) {
          controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
          controller.show(WindowInsetsCompat.Type.systemBars())
        }
      }
    }

    /** Without this Android dims the panel in the middle of a page. */
    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
      runOnUiThread {
        if (enabled) {
          window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        } else {
          window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
      }
    }

    /** Claim (or hand back) the volume rocker for page turns. */
    @JavascriptInterface
    fun setVolumeKeyPaging(enabled: Boolean) {
      volumeKeyPaging = enabled
    }

    /**
     * Told by `registerBackHandler` whether any page currently wants to answer
     * the back gesture. While nothing is registered the native side is the only
     * decider, which keeps the common case free of a JS round trip.
     */
    @JavascriptInterface
    fun setBackInterception(enabled: Boolean) {
      backInterception = enabled
    }

    // ---- Export destination ---------------------------------------------

    /**
     * Always-writable location that needs no permission and is still reachable
     * from a file manager: `Android/data/<pkg>/files/JM`.
     */
    @JavascriptInterface
    fun defaultExportDir(): String {
      val dir = File(getExternalFilesDir(null), "JM")
      if (!dir.exists()) dir.mkdirs()
      return dir.absolutePath
    }

    /** Tree URI of the folder the user picked, or null. */
    @JavascriptInterface
    fun savedExportDir(): String? = prefs().getString(PREF_TREE_URI, null)

    /** Human readable name of the picked folder, or empty. */
    @JavascriptInterface
    fun savedExportDirLabel(): String {
      val uri = prefs().getString(PREF_TREE_URI, null) ?: return ""
      return try {
        DocumentFile.fromTreeUri(this@MainActivity, Uri.parse(uri))?.name ?: ""
      } catch (e: Exception) {
        ""
      }
    }

    /** Opens the system folder picker; the result arrives via a JS callback. */
    @JavascriptInterface
    fun pickExportDir() {
      runOnUiThread {
        try {
          pickDirLauncher?.launch(null)
        } catch (e: Exception) {
          Log.w(TAG, "launch folder picker failed: $e")
          notifyJs("window.__jmShellOnDirPicked && window.__jmShellOnDirPicked(null);")
        }
      }
    }

    @JavascriptInterface
    fun clearExportDir(): Boolean {
      val uri = prefs().getString(PREF_TREE_URI, null) ?: return true
      return try {
        contentResolver.releasePersistableUriPermission(
          Uri.parse(uri),
          Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
        )
        prefs().edit().remove(PREF_TREE_URI).apply()
        true
      } catch (e: Exception) {
        Log.w(TAG, "release tree permission failed: $e")
        prefs().edit().remove(PREF_TREE_URI).apply()
        false
      }
    }

    /**
     * Streams `sourcePath` into the picked folder at `relativePath`
     * (e.g. `漫画名/001-第一话/0001.jpg`), creating directories as needed.
     * Returns an empty string on success, otherwise an error message.
     */
    @JavascriptInterface
    fun copyToTree(relativePath: String, sourcePath: String): String {
      val uriString = prefs().getString(PREF_TREE_URI, null) ?: return "未选择导出目录"
      val parts = relativePath.split('/').filter { it.isNotBlank() }
      if (parts.isEmpty()) return "路径无效"
      val source = File(sourcePath)
      if (!source.isFile) return "源文件不存在"

      return try {
        val tree = DocumentFile.fromTreeUri(this@MainActivity, Uri.parse(uriString))
          ?: return "无法访问所选目录"
        var dir = tree
        for (i in 0 until parts.size - 1) {
          val name = parts[i]
          dir = dir.findFile(name) ?: dir.createDirectory(name)
            ?: return "创建目录失败：$name"
        }
        val fileName = parts.last()
        // Overwrite a previous export of the same file.
        dir.findFile(fileName)?.delete()
        val target = dir.createFile(mimeOf(fileName), fileName)
          ?: return "创建文件失败：$fileName"
        contentResolver.openOutputStream(target.uri)?.use { output ->
          source.inputStream().use { input -> input.copyTo(output, 64 * 1024) }
        } ?: return "无法写入：$fileName"
        ""
      } catch (e: Exception) {
        Log.w(TAG, "copyToTree failed: $e")
        e.toString()
      }
    }

    /** Whether the persisted grant still resolves to a usable folder. */
    @JavascriptInterface
    fun exportDirWritable(): Boolean {
      val uriString = prefs().getString(PREF_TREE_URI, null) ?: return false
      return try {
        DocumentFile.fromTreeUri(this@MainActivity, Uri.parse(uriString))?.canWrite() == true
      } catch (e: Exception) {
        false
      }
    }
  }

  private fun mimeOf(name: String): String =
    when (name.substringAfterLast('.', "").lowercase()) {
      "pdf" -> "application/pdf"
      "png" -> "image/png"
      "webp" -> "image/webp"
      "gif" -> "image/gif"
      "txt" -> "text/plain"
      "json" -> "application/json"
      "zip" -> "application/zip"
      else -> "image/jpeg"
    }

  companion object {
    private const val TAG = "jm-shell"
    private const val PREFS_NAME = "jm_shell_prefs"
    private const val PREF_TREE_URI = "export_tree_uri"

    /** Answers the back gesture; see `src/platform/shell.ts`. */
    private const val CONSUME_BACK_JS =
      "(function(){try{return !!(window.__jmConsumeBack&&window.__jmConsumeBack())}catch(e){return false}})()"
  }
}
