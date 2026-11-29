package com.example.data

import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import com.example.model.TransferFileItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID

object LocalFileHelper {

    fun inspectUri(context: Context, uri: Uri): TransferFileItem? {
        val resolver = context.contentResolver
        var displayName = "shared_file"
        var sizeBytes = -1L

        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) {
                        displayName = cursor.getString(nameIdx) ?: displayName
                    }
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        sizeBytes = cursor.getLong(sizeIdx)
                    }
                }
            }

        if (sizeBytes < 0L) {
            sizeBytes = resolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: 0L
        }

        val cleanName = sanitizeFileName(displayName)
        val ext = cleanName.substringAfterLast('.', "").lowercase(Locale.US)
        val mimeType = resolver.getType(uri)
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: "application/octet-stream"

        return TransferFileItem(
            id = UUID.randomUUID().toString().take(12),
            uriString = uri.toString(),
            name = cleanName,
            sizeBytes = sizeBytes.coerceAtLeast(0L),
            mimeType = mimeType,
            extension = ext
        )
    }

    suspend fun computeSha256(context: Context, uri: Uri): String = withContext(Dispatchers.IO) {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(65536)
        context.contentResolver.openInputStream(uri)?.use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }

    suspend fun computeFileSha256(file: File): String = withContext(Dispatchers.IO) {
        val digest = MessageDigest.getInstance("SHA-256")
        val buffer = ByteArray(65536)
        FileInputStream(file).use { input ->
            while (true) {
                val read = input.read(buffer)
                if (read <= 0) break
                digest.update(buffer, 0, read)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun sanitizeFileName(rawName: String): String {
        val base = rawName
            .substringAfterLast('/')
            .substringAfterLast('\\')
            .replace(Regex("[\\x00-\\x1F<>:\"|?*]"), "_")
            .trim()
        return base.ifEmpty { "file_${System.currentTimeMillis()}" }.take(180)
    }

    fun getAvailableStorageBytes(context: Context): Long {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        val stat = StatFs(dir.absolutePath)
        return stat.availableBytes
    }

    fun getTempPartDir(context: Context): File {
        val dir = File(context.cacheDir, "droplink_parts")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    fun cleanupAllTempParts(context: Context) {
        runCatching {
            val dir = File(context.cacheDir, "droplink_parts")
            if (dir.exists() && dir.isDirectory) {
                dir.listFiles()?.forEach { file ->
                    runCatching { file.delete() }
                }
            }
        }
    }

    fun getDropLinkFallbackDownloadsDir(context: Context): File {
        val base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: context.filesDir
        val dir = File(base, "DropLink")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    /**
     * Moves a verified temporary file into public Downloads/DropLink (API 29+) or app Downloads/DropLink (API 24-28),
     * handling duplicate filenames safely without overwriting existing files.
     */
    suspend fun saveVerifiedFileToDownloads(
        context: Context,
        tempFile: File,
        requestedName: String,
        mimeType: String
    ): Uri = withContext(Dispatchers.IO) {
        val cleanName = sanitizeFileName(requestedName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val uniqueName = resolveUniqueMediaStoreName(resolver, cleanName)
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, uniqueName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/DropLink")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            val targetUri = resolver.insert(collection, values)
                ?: return@withContext saveToAppDownloadsDir(context, tempFile, cleanName)

            try {
                resolver.openOutputStream(targetUri)?.use { out ->
                    FileInputStream(tempFile).use { input ->
                        val buffer = ByteArray(65536)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            out.write(buffer, 0, read)
                        }
                        out.flush()
                    }
                }
                val finishValues = ContentValues().apply {
                    put(MediaStore.Downloads.IS_PENDING, 0)
                }
                resolver.update(targetUri, finishValues, null, null)
                tempFile.delete()
                targetUri
            } catch (e: Exception) {
                resolver.delete(targetUri, null, null)
                saveToAppDownloadsDir(context, tempFile, cleanName)
            }
        } else {
            saveToAppDownloadsDir(context, tempFile, cleanName)
        }
    }

    private fun saveToAppDownloadsDir(context: Context, tempFile: File, cleanName: String): Uri {
        val dir = getDropLinkFallbackDownloadsDir(context)
        val target = resolveUniqueFile(dir, cleanName)
        FileInputStream(tempFile).use { input ->
            FileOutputStream(target).use { out ->
                val buffer = ByteArray(65536)
                while (true) {
                    val read = input.read(buffer)
                    if (read <= 0) break
                    out.write(buffer, 0, read)
                }
                out.flush()
            }
        }
        tempFile.delete()
        return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", target)
    }

    private fun resolveUniqueMediaStoreName(resolver: ContentResolver, fileName: String): String {
        val dotIdx = fileName.lastIndexOf('.')
        val stem = if (dotIdx > 0) fileName.substring(0, dotIdx) else fileName
        val ext = if (dotIdx > 0) fileName.substring(dotIdx) else ""
        val collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)

        var candidate = fileName
        var counter = 1
        while (counter <= 100) {
            val exists = resolver.query(
                collection,
                arrayOf(MediaStore.Downloads._ID),
                "${MediaStore.Downloads.DISPLAY_NAME} = ?",
                arrayOf(candidate),
                null
            )?.use { it.count > 0 } ?: false
            if (!exists) return candidate
            candidate = "$stem ($counter)$ext"
            counter++
        }
        return "${stem}_${System.currentTimeMillis()}$ext"
    }

    fun resolveUniqueFile(dir: File, fileName: String): File {
        val dotIdx = fileName.lastIndexOf('.')
        val stem = if (dotIdx > 0) fileName.substring(0, dotIdx) else fileName
        val ext = if (dotIdx > 0) fileName.substring(dotIdx) else ""
        var candidate = File(dir, fileName)
        var counter = 1
        while (candidate.exists()) {
            candidate = File(dir, "$stem ($counter)$ext")
            counter++
        }
        return candidate
    }

    fun openFile(context: Context, uriString: String, mimeType: String): Boolean {
        return runCatching {
            val uri = Uri.parse(uriString)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType.ifBlank { "*/*" })
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(Intent.createChooser(intent, "Open with").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            true
        }.getOrDefault(false)
    }

    fun shareFile(context: Context, uriString: String, mimeType: String, fileName: String): Boolean {
        return runCatching {
            val uri = Uri.parse(uriString)
            val intent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType.ifBlank { "*/*" }
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, fileName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(Intent.createChooser(intent, "Share $fileName").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            true
        }.getOrDefault(false)
    }

    fun formatBytes(bytes: Long): String {
        if (bytes < 1024L) return "$bytes B"
        val kb = bytes / 1024.0
        if (kb < 1024.0) return String.format(Locale.US, "%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024.0) return String.format(Locale.US, "%.2f MB", mb)
        val gb = mb / 1024.0
        return String.format(Locale.US, "%.2f GB", gb)
    }

    fun formatSpeed(bytesPerSec: Long): String {
        return "${formatBytes(bytesPerSec.coerceAtLeast(0L))}/s"
    }

    fun formatDuration(seconds: Long): String {
        val s = seconds.coerceAtLeast(0L)
        val mins = s / 60
        val secs = s % 60
        return if (mins > 0) "${mins}m ${secs}s" else "${secs}s"
    }
}
