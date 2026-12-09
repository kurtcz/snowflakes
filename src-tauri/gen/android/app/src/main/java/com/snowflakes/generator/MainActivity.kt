package com.snowflakes.generator

import android.content.ContentValues
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.core.content.FileProvider
import java.io.File

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
  }

  override fun onWebViewCreate(webView: WebView) {
    webView.addJavascriptInterface(Bridge(), "SnowflakesAndroid")
    // The flake's sound is on by default in the app: let it start without a first tap.
    webView.settings.mediaPlaybackRequiresUserGesture = false
  }

  /**
   * Android's WebView has no Web Share API and ignores download links, so the page
   * writes its PNG or MP4 to the app cache (cacheDir/exports) and hands us the file name.
   */
  inner class Bridge {
    private fun exported(name: String): File {
      val dir = File(cacheDir, "exports")
      val file = File(dir, name)
      require(file.canonicalFile.parentFile == dir.canonicalFile && file.isFile) { "No such export: $name" }
      return file
    }

    /** Copies the export into Pictures/Snowflakes (a PNG) or Movies/Snowflakes (an MP4). Returns "" or an error message. */
    @JavascriptInterface
    fun save(name: String): String = try {
      val file = exported(name)
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IllegalStateException("Saving needs Android 10 or newer")
      val video = name.endsWith(".mp4")
      val collection = if (video) MediaStore.Video.Media.EXTERNAL_CONTENT_URI else MediaStore.Images.Media.EXTERNAL_CONTENT_URI
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, if (video) "video/mp4" else "image/png")
        put(MediaStore.MediaColumns.RELATIVE_PATH, "${if (video) Environment.DIRECTORY_MOVIES else Environment.DIRECTORY_PICTURES}/Snowflakes")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val uri = contentResolver.insert(collection, values)
        ?: throw IllegalStateException(if (video) "Could not create the video" else "Could not create the picture")
      contentResolver.openOutputStream(uri)!!.use { out -> file.inputStream().use { it.copyTo(out) } }
      contentResolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
      file.delete()
      ""
    } catch (e: Exception) {
      e.message ?: e.toString()
    }

    /** Opens the system share sheet with the export (if any) and the text. */
    @JavascriptInterface
    fun share(name: String, title: String, text: String): String = try {
      val intent = Intent(Intent.ACTION_SEND).apply {
        putExtra(Intent.EXTRA_TITLE, title)
        putExtra(Intent.EXTRA_TEXT, text)
        if (name.isEmpty()) {
          type = "text/plain"
        } else {
          val uri = FileProvider.getUriForFile(this@MainActivity, "$packageName.fileprovider", exported(name))
          type = if (name.endsWith(".mp4")) "video/mp4" else "image/png"
          putExtra(Intent.EXTRA_STREAM, uri)
          clipData = android.content.ClipData.newRawUri(null, uri)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
      }
      runOnUiThread { startActivity(Intent.createChooser(intent, title)) }
      ""
    } catch (e: Exception) {
      e.message ?: e.toString()
    }
  }
}
