package com.example.network

import android.content.Context
import android.net.Uri
import android.os.Build
import com.example.data.LocalFileHelper
import com.example.model.TransferFileItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class ClientSessionSnapshot(
    val status: String,
    val approved: Boolean,
    val deviceName: String,
    val mode: String,
    val files: List<TransferFileItem>
)

sealed class ClientConnectResult {
    data class Authenticated(val token: String, val senderDeviceName: String) : ClientConnectResult()
    data class Error(val message: String, val isClientIsolationHint: Boolean = false) : ClientConnectResult()
}

class LocalTransferClient(private val context: Context) {

    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    companion object {
        private const val STORAGE_HEADROOM_BYTES = 32L * 1024L * 1024L
    }

    suspend fun authenticate(
        host: String,
        port: Int,
        code: String,
        localDeviceName: String
    ): ClientConnectResult = withContext(Dispatchers.IO) {
        if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) {
            return@withContext ClientConnectResult.Error(
                "Blocked non-local address ($host). DropLink only connects to devices on the same Wi-Fi network."
            )
        }
        val baseUrl = "http://$host:$port"
        try {
            val infoReq = Request.Builder().url("$baseUrl/api/v1/info").get().build()
            val senderName = client.newCall(infoReq).execute().use { resp ->
                if (!resp.isSuccessful) {
                    return@withContext ClientConnectResult.Error("Host returned HTTP ${resp.code}.")
                }
                val infoJson = JSONObject(resp.body?.string().orEmpty())
                if (!infoJson.optBoolean("active", false)) {
                    return@withContext ClientConnectResult.Error("No active transfer session or code expired.")
                }
                infoJson.optString("deviceName", "Sender")
            }

            val authBody = JSONObject().apply {
                put("protocolVersion", LocalTransferServer.PROTOCOL_VERSION)
                put("code", code.trim())
                put("peerName", localDeviceName)
                put("peerPlatform", "Android ${Build.VERSION.RELEASE}")
            }.toString().toRequestBody(jsonMediaType)

            val authReq = Request.Builder()
                .url("$baseUrl/api/v1/auth")
                .post(authBody)
                .build()

            client.newCall(authReq).execute().use { resp ->
                val raw = resp.body?.string().orEmpty()
                val json = runCatching { JSONObject(raw) }.getOrNull()
                if (!resp.isSuccessful) {
                    val msg = json?.optString("error")?.takeIf { it.isNotBlank() }
                        ?: "Verification failed (HTTP ${resp.code})."
                    return@withContext ClientConnectResult.Error(msg)
                }
                val token = json?.optString("token").orEmpty()
                if (token.isEmpty()) {
                    return@withContext ClientConnectResult.Error("Invalid auth response from sender.")
                }
                ClientConnectResult.Authenticated(token = token, senderDeviceName = senderName)
            }
        } catch (e: SocketTimeoutException) {
            ClientConnectResult.Error(
                "Connection timed out reaching $host:$port. Your Wi-Fi router may have AP/Client Isolation enabled, or the device is on a different subnet.",
                isClientIsolationHint = true
            )
        } catch (e: ConnectException) {
            ClientConnectResult.Error(
                "Unable to connect to $host:$port on local Wi-Fi. Verify both devices are on the same Wi-Fi and the sender session is open.",
                isClientIsolationHint = true
            )
        } catch (e: Exception) {
            ClientConnectResult.Error(e.message ?: "Local connection error")
        }
    }

    suspend fun fetchSession(host: String, port: Int, token: String): Result<ClientSessionSnapshot> =
        withContext(Dispatchers.IO) {
            runCatching {
                require(LocalNetworkMonitor.isPrivateLanIpv4(host)) { "LAN addresses only" }
                val req = Request.Builder()
                    .url("http://$host:$port/api/v1/session")
                    .header("Authorization", "Bearer $token")
                    .get()
                    .build()
                client.newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    val json = JSONObject(raw)
                    if (!resp.isSuccessful) {
                        error(json.optString("error", "Session closed (HTTP ${resp.code})"))
                    }
                    val filesArr = json.optJSONArray("files")
                    val files = buildList {
                        if (filesArr != null) {
                            for (i in 0 until filesArr.length()) {
                                val f = filesArr.getJSONObject(i)
                                add(
                                    TransferFileItem(
                                        id = "rx_$i",
                                        uriString = "",
                                        name = f.optString("name", "file_$i"),
                                        sizeBytes = f.optLong("sizeBytes", 0L),
                                        mimeType = f.optString("mimeType", "application/octet-stream"),
                                        extension = f.optString("extension", ""),
                                        sha256 = f.optString("sha256", "")
                                    )
                                )
                            }
                        }
                    }
                    ClientSessionSnapshot(
                        status = json.optString("status", "pending"),
                        approved = json.optBoolean("approved", false),
                        deviceName = json.optString("deviceName", "Sender"),
                        mode = json.optString("mode", "send"),
                        files = files
                    )
                }
            }
        }

    suspend fun sendAction(host: String, port: Int, token: String, action: String) =
        withContext(Dispatchers.IO) {
            runCatching {
                if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) return@runCatching
                val body = JSONObject().put("action", action).toString().toRequestBody(jsonMediaType)
                val req = Request.Builder()
                    .url("http://$host:$port/api/v1/receiver-action")
                    .header("Authorization", "Bearer $token")
                    .post(body)
                    .build()
                client.newCall(req).execute().close()
            }
        }

    suspend fun downloadFilesWithResume(
        host: String,
        port: Int,
        token: String,
        sessionKey: String,
        files: List<TransferFileItem>,
        chunkSizeKb: Int,
        pauseFlag: AtomicBoolean,
        cancelFlag: AtomicBoolean,
        onProgress: (fileIdx: Int, fileName: String, bytesDone: Long, totalBytes: Long, speedBps: Long) -> Unit,
        onFileVerified: (TransferFileItem, Uri) -> Unit
    ): Result<List<Pair<TransferFileItem, Uri>>> = withContext(Dispatchers.IO) {
        val partDir = LocalFileHelper.getTempPartDir(context)
        val createdPartFiles = mutableListOf<File>()
        try {
            require(LocalNetworkMonitor.isPrivateLanIpv4(host)) { "LAN addresses only" }
            val totalSessionBytes = files.sumOf { it.sizeBytes }
            val available = LocalFileHelper.getAvailableStorageBytes(context)
            if (totalSessionBytes + STORAGE_HEADROOM_BYTES > available) {
                error(
                    "Insufficient storage: need ${LocalFileHelper.formatBytes(totalSessionBytes)} (+32 MB free space), available ${LocalFileHelper.formatBytes(available)}."
                )
            }

            val savedResults = mutableListOf<Pair<TransferFileItem, Uri>>()
            var completedPreviousBytes = 0L
            val startTime = System.currentTimeMillis()
            val bufferSize = (chunkSizeKb * 1024).coerceIn(65536, 512 * 1024)

            for ((index, item) in files.withIndex()) {
                if (cancelFlag.get()) error("Transfer cancelled")
                val partFile = File(partDir, "${sessionKey.take(10)}_$index.part")
                createdPartFiles.add(partFile)
                var existingBytes = if (partFile.exists()) partFile.length() else 0L
                if (existingBytes > item.sizeBytes) {
                    partFile.delete()
                    existingBytes = 0L
                }

                while (existingBytes < item.sizeBytes || (item.sizeBytes == 0L && !partFile.exists())) {
                    if (cancelFlag.get()) error("Transfer cancelled")
                    while (pauseFlag.get() && !cancelFlag.get()) {
                        delay(250)
                    }
                    if (cancelFlag.get()) error("Transfer cancelled")

                    val reqBuilder = Request.Builder()
                        .url("http://$host:$port/api/v1/file/$index")
                        .header("Authorization", "Bearer $token")
                    if (existingBytes > 0L) {
                        reqBuilder.header("Range", "bytes=$existingBytes-")
                    }

                    var retryNeeded = false
                    try {
                        client.newCall(reqBuilder.build()).execute().use { resp ->
                            if (resp.code == 423) {
                                delay(400)
                                retryNeeded = true
                                return@use
                            }
                            if (resp.code == 410) {
                                error("Transfer cancelled by sender")
                            }
                            if (!resp.isSuccessful && resp.code != 206) {
                                error("Download failed (HTTP ${resp.code}) for ${item.name}")
                            }
                            val appendMode = resp.code == 206 && existingBytes > 0L
                            if (!appendMode && existingBytes > 0L) {
                                existingBytes = 0L
                            }
                            val bodyStream = resp.body?.byteStream() ?: error("Empty response stream")
                            FileOutputStream(partFile, appendMode).use { fos ->
                                val buf = ByteArray(bufferSize)
                                var lastReport = 0L
                                while (!cancelFlag.get() && !pauseFlag.get()) {
                                    val read = bodyStream.read(buf)
                                    if (read <= 0) break
                                    fos.write(buf, 0, read)
                                    existingBytes += read
                                    val now = System.currentTimeMillis()
                                    if (now - lastReport >= 180L || existingBytes >= item.sizeBytes) {
                                        lastReport = now
                                        val totalDone = completedPreviousBytes + existingBytes
                                        val elapsedSec = ((now - startTime).coerceAtLeast(200L)) / 1000.0
                                        val speed = (totalDone / elapsedSec).toLong()
                                        onProgress(index, item.name, totalDone, totalSessionBytes, speed)
                                    }
                                }
                                fos.flush()
                            }
                        }
                    } catch (e: Exception) {
                        if (cancelFlag.get()) throw e
                        if (pauseFlag.get()) {
                            retryNeeded = true
                        } else {
                            delay(800)
                            retryNeeded = true
                            val probe = fetchSession(host, port, token)
                            if (probe.isFailure) {
                                throw e
                            }
                        }
                    }
                    if (!retryNeeded && existingBytes >= item.sizeBytes) break
                }

                // Verify exact byte count & mandatory SHA-256 before committing!
                val actualLen = partFile.length()
                if (actualLen != item.sizeBytes) {
                    error("Incomplete file detected for ${item.name} ($actualLen / ${item.sizeBytes} bytes)")
                }
                val computedSha = LocalFileHelper.computeFileSha256(partFile)
                if (item.sizeBytes > 0L && item.sha256.isBlank()) {
                    error("Sender omitted SHA-256 checksum for ${item.name}; refusing unverified file.")
                }
                if (item.sha256.isNotBlank() && !computedSha.equals(item.sha256, ignoreCase = true)) {
                    error("Checksum mismatch for ${item.name}. File may be corrupted.")
                }

                val savedUri = LocalFileHelper.saveVerifiedFileToDownloads(
                    context = context,
                    tempFile = partFile,
                    requestedName = item.name,
                    mimeType = item.mimeType
                )
                val verifiedItem = item.copy(
                    uriString = savedUri.toString(),
                    sha256 = computedSha,
                    bytesTransferred = actualLen,
                    verified = true
                )
                savedResults.add(verifiedItem to savedUri)
                onFileVerified(verifiedItem, savedUri)
                completedPreviousBytes += item.sizeBytes
            }

            sendAction(host, port, token, "complete")
            Result.success(savedResults)
        } catch (e: Exception) {
            // Always clean up partial temp files on cancel, mismatch, or failure
            createdPartFiles.forEach { runCatching { it.delete() } }
            Result.failure(e)
        }
    }
}
