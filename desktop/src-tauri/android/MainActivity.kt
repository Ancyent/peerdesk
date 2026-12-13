package io.peerdesk.desktop

import android.content.ClipData
import android.content.ClipboardManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

/** Put over the generated one by scripts/android-shell.sh: `tauri android init`
 *  writes its own each time. The page's side is desktop/src/phone/shell.ts. */
class MainActivity : TauriActivity() {
  private lateinit var root: View
  private lateinit var clipboard: ClipboardManager

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Here, not where it is used: old versions want a thread with a looper.
    clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
    root = findViewById(android.R.id.content)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) window.isNavigationBarContrastEnforced = false
    // The page gets what the clock, the camera, the navigation buttons and the
    // keyboard leave free. Web views differ in how much of that they tell it.
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val taken = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
      )
      view.setPadding(taken.left, taken.top, taken.right, taken.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webView.addJavascriptInterface(Shell(), "PeerDeskShell")
  }

  private fun bars() = WindowCompat.getInsetsController(window, root)

  /** Called from the page, on a thread of the web view's. */
  inner class Shell {
    @JavascriptInterface
    fun bars(color: Int, dark: Boolean) = runOnUiThread {
      root.setBackgroundColor(Color.rgb((color shr 16) and 0xff, (color shr 8) and 0xff, color and 0xff))
      bars().isAppearanceLightStatusBars = !dark
      bars().isAppearanceLightNavigationBars = !dark
    }

    @JavascriptInterface
    fun keepAwake(on: Boolean) = runOnUiThread {
      if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    @JavascriptInterface
    fun immersive(on: Boolean) = runOnUiThread {
      bars().systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
      if (on) bars().hide(WindowInsetsCompat.Type.systemBars())
      else bars().show(WindowInsetsCompat.Type.systemBars())
    }

    @JavascriptInterface
    fun copy(text: String) = runOnUiThread { clipboard.setPrimaryClip(ClipData.newPlainText("PeerDesk", text)) }

    @JavascriptInterface
    fun paste(): String = try {
      clipboard.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.coerceToText(this@MainActivity)?.toString() ?: ""
    } catch (e: RuntimeException) {
      ""
    }
  }
}
