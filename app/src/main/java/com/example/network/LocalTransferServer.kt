package com.example.network

import android.content.Context
import android.net.Uri
import com.example.data.LocalFileHelper
import com.example.model.PendingPeerRequest
import com.example.model.SessionPhase
import com.example.model.TransferFileItem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

private class UploadSlotState(
    val index: Int,
    val item: TransferFileItem,
    val partFile: File,
    @Volatile var bytesWritten: Long = 0L,
    @Volatile var verified: Boolean = false
)

class LocalTransferServer(
    private val securityManager: SecuritySessionManager,
    private val onPeerAuthRequested: (PendingPeerRequest) -> Unit,
    private val onTransferStateChanged: (SessionPhase, Long, Long, Long, String) -> Unit,
    private val openContentStream: (String) -> InputStream?,
    private val uploadTempDirProvider: () -> File,
    private val availableStorageProvider: () -> Long,
    private val onUploadFilesDeclared: (List<TransferFileItem>) -> Unit = {},
    private val onUploadFileVerified: suspend (TransferFileItem, File) -> String? = { _, f -> f.absolutePath }
) {
    constructor(
        context: Context,
        securityManager: SecuritySessionManager,
        onPeerAuthRequested: (PendingPeerRequest) -> Unit,
        onTransferStateChanged: (SessionPhase, Long, Long, Long, String) -> Unit,
        onUploadFilesDeclared: (List<TransferFileItem>) -> Unit = {},
        onUploadFileVerified: suspend (TransferFileItem, File) -> String? = { item, partFile ->
            LocalFileHelper.saveVerifiedFileToDownloads(context, partFile, item.name, item.mimeType).toString()
        }
    ) : this(
        securityManager = securityManager,
        onPeerAuthRequested = onPeerAuthRequested,
        onTransferStateChanged = onTransferStateChanged,
        openContentStream = { uriStr -> context.contentResolver.openInputStream(Uri.parse(uriStr)) },
        uploadTempDirProvider = { LocalFileHelper.getTempPartDir(context) },
        availableStorageProvider = { LocalFileHelper.getAvailableStorageBytes(context) },
        onUploadFilesDeclared = onUploadFilesDeclared,
        onUploadFileVerified = onUploadFileVerified
    )

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var serverSocket: ServerSocket? = null
    private var acceptJob: Job? = null

    @Volatile
    var port: Int = 0
        private set

    @Volatile
    private var deviceName: String = "DropLink Android"

    @Volatile
    private var filesToServe: List<TransferFileItem> = emptyList()

    @Volatile
    private var serverMode: String = "send"

    @Volatile
    private var chunkSizeBytes: Int = 256 * 1024

    private val isPaused = AtomicBoolean(false)
    private val isCancelled = AtomicBoolean(false)
    private val totalBytesStreamed = AtomicLong(0L)
    private val transferStartMs = AtomicLong(0L)
    private val uploadSlots = ConcurrentHashMap<Int, UploadSlotState>()
    @Volatile
    private var totalDeclaredUploadBytes: Long = 0L

    companion object {
        const val PROTOCOL_VERSION = "1.0"
        private const val MAX_JSON_BODY_BYTES = 16_384L
        private const val MAX_UPLOAD_INIT_BYTES = 32_768L
        const val MAX_UPLOAD_CHUNK_BYTES = 1_048_576L
        private const val MAX_UPLOAD_FILES = 100
        private const val STORAGE_HEADROOM_BYTES = 32L * 1024L * 1024L
        private const val MAX_HEADERS = 64
        private const val PREFERRED_PORT = 53318
    }

    fun start(
        bindIp: String,
        deviceName: String,
        files: List<TransferFileItem>,
        chunkSizeKb: Int,
        preferredPort: Int = PREFERRED_PORT
    ): Int {
        return startInternal(
            bindIp = bindIp,
            deviceName = deviceName,
            mode = "send",
            files = files,
            chunkSizeKb = chunkSizeKb,
            preferredPort = preferredPort
        )
    }

    fun startReceiveHost(
        bindIp: String,
        deviceName: String,
        chunkSizeKb: Int = 256,
        preferredPort: Int = PREFERRED_PORT
    ): Int {
        return startInternal(
            bindIp = bindIp,
            deviceName = deviceName,
            mode = "receive",
            files = emptyList(),
            chunkSizeKb = chunkSizeKb,
            preferredPort = preferredPort
        )
    }

    private fun startInternal(
        bindIp: String,
        deviceName: String,
        mode: String,
        files: List<TransferFileItem>,
        chunkSizeKb: Int,
        preferredPort: Int
    ): Int {
        require(LocalNetworkMonitor.isPrivateLanIpv4(bindIp)) {
            "Refusing to bind local transfer server to non-LAN address: $bindIp"
        }
        stop()
        this.serverMode = mode
        this.deviceName = deviceName
        this.filesToServe = files
        this.chunkSizeBytes = (chunkSizeKb * 1024).coerceIn(65536, 1024 * 1024)
        isPaused.set(false)
        isCancelled.set(false)
        totalBytesStreamed.set(0L)
        transferStartMs.set(0L)
        totalDeclaredUploadBytes = 0L
        cleanupUploadSlots()

        val addr = InetAddress.getByName(bindIp)
        val socket = if (preferredPort > 0) {
            runCatching { ServerSocket(preferredPort, 32, addr) }.getOrElse {
                ServerSocket(0, 32, addr)
            }
        } else {
            ServerSocket(0, 32, addr)
        }
        serverSocket = socket
        port = socket.localPort

        acceptJob = scope.launch {
            while (isActive && !socket.isClosed) {
                try {
                    val client = socket.accept()
                    launch { handleClient(client) }
                } catch (_: Exception) {
                    if (socket.isClosed) break
                }
            }
        }
        return port
    }

    private fun cleanupUploadSlots() {
        uploadSlots.values.forEach { slot ->
            if (!slot.verified) {
                runCatching { slot.partFile.delete() }
            }
        }
        uploadSlots.clear()
    }

    fun setPaused(paused: Boolean) {
        isPaused.set(paused)
    }

    fun markCancelled() {
        isCancelled.set(true)
        cleanupUploadSlots()
    }

    fun stop() {
        isCancelled.set(true)
        cleanupUploadSlots()
        runCatching { serverSocket?.close() }
        serverSocket = null
        acceptJob?.cancel()
        acceptJob = null
        port = 0
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 30_000
            val input = BufferedInputStream(sock.getInputStream(), 65536)
            val output = BufferedOutputStream(sock.getOutputStream(), 65536)
            val remoteIp = sock.inetAddress?.hostAddress ?: "unknown"

            if (!LocalNetworkMonitor.isPrivateLanIpv4(remoteIp)) {
                sendJson(output, 403, jsonError("Local LAN peers only"), null)
                return
            }

            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val fullPath = parts[1]
            val path = fullPath.substringBefore("?")

            val headers = mutableMapOf<String, String>()
            var headerCount = 0
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                if (++headerCount > MAX_HEADERS) {
                    sendJson(output, 400, jsonError("Too many headers"), null)
                    return
                }
                val colon = line.indexOf(':')
                if (colon > 0) {
                    headers[line.substring(0, colon).trim().lowercase()] =
                        line.substring(colon + 1).trim()
                }
            }

            // Reject HTTP request smuggling indicators
            if (headers.containsKey("transfer-encoding")) {
                sendJson(output, 400, jsonError("Chunked request encoding not supported"), null)
                return
            }

            // Validate Host header against private LAN IPv4
            val hostHeader = headers["host"]?.substringBefore(":")?.trim()
            if (!hostHeader.isNullOrEmpty() && !LocalNetworkMonitor.isPrivateLanIpv4(hostHeader)) {
                sendJson(output, 403, jsonError("Invalid Host header"), null)
                return
            }

            // Validate Origin header (never use wildcard * CORS)
            val originHeader = headers["origin"]?.trim()
            val allowedOrigin = resolveAllowedOrigin(originHeader)
            if (originHeader != null && allowedOrigin == null) {
                sendJson(output, 403, jsonError("Origin not allowed"), null)
                return
            }

            val allowPrivateNetwork =
                headers["access-control-request-private-network"]?.equals("true", ignoreCase = true) == true

            if (method == "OPTIONS") {
                sendResponse(output, 204, "text/plain", ByteArray(0), allowedOrigin, allowPrivateNetwork)
                return
            }

            val isUploadChunkPath = method == "POST" &&
                (path.startsWith("/api/v1/upload/chunk/") || path.startsWith("/api/upload/chunk/"))
            val isUploadInitPath = method == "POST" &&
                (path == "/api/v1/upload/init" || path == "/api/upload/init")
            val maxAllowedBody = when {
                isUploadChunkPath -> MAX_UPLOAD_CHUNK_BYTES
                isUploadInitPath -> MAX_UPLOAD_INIT_BYTES
                else -> MAX_JSON_BODY_BYTES
            }

            val contentLengthRaw = headers["content-length"]
            val contentLength = if (contentLengthRaw != null) {
                val parsed = contentLengthRaw.toLongOrNull()
                if (parsed == null || parsed < 0L) {
                    sendJson(output, 400, jsonError("Invalid Content-Length"), allowedOrigin)
                    return
                }
                if (parsed > maxAllowedBody) {
                    sendJson(output, 413, jsonError("Payload too large"), allowedOrigin)
                    return
                }
                parsed
            } else 0L

            val authToken = headers["authorization"]?.removePrefix("Bearer ")?.trim()

            when {
                method == "GET" && path == "/" -> {
                    val html = WebPortalHtml.buildHtml(deviceName, serverMode)
                    sendResponse(output, 200, "text/html; charset=utf-8", html.toByteArray(Charsets.UTF_8), allowedOrigin)
                }

                method == "GET" && path == "/manifest.webmanifest" -> {
                    sendResponse(
                        output,
                        200,
                        "application/manifest+json",
                        WebPortalHtml.manifestJson().toByteArray(Charsets.UTF_8),
                        allowedOrigin
                    )
                }

                method == "GET" && (path == "/droplink-logo.svg" || path == "/favicon.svg") -> {
                    sendResponse(
                        output,
                        200,
                        "image/svg+xml; charset=utf-8",
                        WebPortalHtml.logoSvg().toByteArray(Charsets.UTF_8),
                        allowedOrigin
                    )
                }

                method == "GET" && (path == "/api/v1/info" || path == "/api/info") -> {
                    val active = securityManager.isActive && !securityManager.isExpired()
                    val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"deviceName":${jsonQuote(deviceName)},"platform":"Android","mode":${jsonQuote(serverMode)},"active":$active,"sessionId":${jsonQuote(securityManager.sessionId.take(12))},"expiresAtMs":${securityManager.expiresAtMs},"remainingSec":${securityManager.remainingExpirySeconds()},"capabilities":["dl","ul","range","sha256"]}"""
                    sendJson(output, 200, jsonStr, allowedOrigin)
                }

                method == "POST" && (path == "/api/v1/auth" || path == "/api/auth") -> {
                    val bodyStr = String(readFixedBody(input, contentLength), Charsets.UTF_8)
                    val fields = parseSimpleJsonObject(bodyStr)
                    if (fields == null) {
                        sendJson(output, 400, jsonError("Malformed JSON request"), allowedOrigin)
                        return
                    }
                    val reqVer = fields["protocolVersion"] ?: PROTOCOL_VERSION
                    if (reqVer.isNotBlank() && reqVer != PROTOCOL_VERSION) {
                        sendJson(output, 400, jsonError("Unsupported protocol version: $reqVer"), allowedOrigin)
                        return
                    }
                    val code = fields["code"].orEmpty()
                    val sid = fields["sessionId"] ?: fields["sid"]
                    val peerName = fields["peerName"] ?: "Local Device"
                    val peerPlatform = fields["peerPlatform"] ?: "Unknown"

                    when (val res = securityManager.authenticatePeer(code, peerName, peerPlatform, remoteIp, sid)) {
                        is CodeAuthResult.Success -> {
                            onPeerAuthRequested(
                                PendingPeerRequest(
                                    peerId = res.peer.peerId,
                                    peerName = res.peer.peerName,
                                    peerPlatform = res.peer.peerPlatform,
                                    remoteIp = remoteIp
                                )
                            )
                            val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"token":${jsonQuote(res.peer.token)},"peerId":${jsonQuote(res.peer.peerId)},"expiresAtMs":${securityManager.expiresAtMs}}"""
                            sendJson(output, 200, jsonStr, allowedOrigin)
                        }
                        is CodeAuthResult.InvalidCode -> {
                            sendJson(
                                output,
                                401,
                                jsonError("Invalid 6-digit code. ${res.remainingAttempts} attempt(s) left before cooldown."),
                                allowedOrigin
                            )
                        }
                        is CodeAuthResult.RateLimited -> {
                            sendJson(
                                output,
                                429,
                                jsonError("Too many wrong codes. Try again in ${res.retryAfterSeconds}s."),
                                allowedOrigin
                            )
                        }
                        CodeAuthResult.Expired -> {
                            sendJson(output, 410, jsonError("Transfer code expired after 10 minutes."), allowedOrigin)
                        }
                        CodeAuthResult.NoActiveSession -> {
                            sendJson(output, 404, jsonError("No active transfer session on this device."), allowedOrigin)
                        }
                    }
                }

                method == "GET" && (path == "/api/v1/session" || path == "/api/session") -> {
                    val peer = securityManager.validateToken(authToken, remoteIp)
                    if (peer == null) {
                        sendJson(output, 401, jsonError("Unauthorized or expired session"), allowedOrigin)
                        return
                    }
                    val statusStr = when {
                        isCancelled.get() -> "cancelled"
                        peer.rejected -> "rejected"
                        isPaused.get() -> "paused"
                        peer.approved -> "approved"
                        else -> "pending"
                    }
                    val filesJsonArray = if (peer.approved && !peer.rejected && !isCancelled.get()) {
                        filesToServe.mapIndexed { idx, f ->
                            """{"index":$idx,"name":${jsonQuote(f.name)},"sizeBytes":${f.sizeBytes},"mimeType":${jsonQuote(f.mimeType)},"extension":${jsonQuote(f.extension)},"sha256":${jsonQuote(f.sha256)}}"""
                        }.joinToString(",", prefix = "[", postfix = "]")
                    } else {
                        "[]"
                    }
                    val jsonStr = """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"status":${jsonQuote(statusStr)},"approved":${peer.approved},"mode":${jsonQuote(serverMode)},"sessionId":${jsonQuote(securityManager.sessionId.take(12))},"expiresAtMs":${securityManager.expiresAtMs},"remainingSec":${securityManager.remainingExpirySeconds()},"deviceName":${jsonQuote(deviceName)},"files":$filesJsonArray}"""
                    sendJson(output, 200, jsonStr, allowedOrigin)
                }

                method == "POST" && (path == "/api/v1/receiver-action" || path == "/api/receiver-action") -> {
                    val peer = securityManager.validateToken(authToken, remoteIp)
                    if (peer == null) {
                        sendJson(output, 401, jsonError("Unauthorized"), allowedOrigin)
                        return
                    }
                    val body = String(readFixedBody(input, contentLength), Charsets.UTF_8)
                    val action = parseSimpleJsonObject(body)?.get("action").orEmpty()
                    val totalSize = filesToServe.sumOf { it.sizeBytes }

                    if (action == "reject" || action == "cancel") {
                        isCancelled.set(true)
                        val msg = if (action == "reject") "Receiver rejected transfer" else "Cancelled by receiver"
                        onTransferStateChanged(SessionPhase.CANCELLED, totalBytesStreamed.get(), totalSize, 0L, msg)
                        sendJson(output, 200, """{"ok":true}""", allowedOrigin)
                        return
                    }

                    if (!peer.approved) {
                        sendJson(output, 403, jsonError("Sender approval pending"), allowedOrigin)
                        return
                    }

                    when (action) {
                        "accept" -> {
                            transferStartMs.compareAndSet(0L, System.currentTimeMillis())
                            onTransferStateChanged(SessionPhase.TRANSFERRING, totalBytesStreamed.get(), totalSize, 0L, "Receiver accepted transfer")
                        }
                        "pause" -> {
                            isPaused.set(true)
                            onTransferStateChanged(SessionPhase.PAUSED, totalBytesStreamed.get(), totalSize, 0L, "Transfer paused by receiver")
                        }
                        "resume" -> {
                            isPaused.set(false)
                            onTransferStateChanged(SessionPhase.TRANSFERRING, totalBytesStreamed.get(), totalSize, 0L, "Transfer resumed")
                        }
                        "complete" -> {
                            onTransferStateChanged(SessionPhase.COMPLETED, totalSize, totalSize, 0L, "Transfer completed & verified")
                        }
                        else -> {
                            sendJson(output, 400, jsonError("Unknown receiver action"), allowedOrigin)
                            return
                        }
                    }
                    sendJson(output, 200, """{"ok":true}""", allowedOrigin)
                }

                method == "GET" && (path.startsWith("/api/v1/file/") || path.startsWith("/api/file/")) -> {
                    val peer = securityManager.validateToken(authToken, remoteIp)
                    if (peer == null || !peer.approved || peer.rejected) {
                        sendJson(output, 403, jsonError("Transfer not approved"), allowedOrigin)
                        return
                    }
                    if (isCancelled.get() || securityManager.isExpired()) {
                        sendJson(output, 410, jsonError("Transfer cancelled or expired"), allowedOrigin)
                        return
                    }
                    if (isPaused.get()) {
                        sendJson(output, 423, jsonError("Transfer paused"), allowedOrigin)
                        return
                    }
                    val idxStr = if (path.startsWith("/api/v1/file/")) {
                        path.removePrefix("/api/v1/file/")
                    } else {
                        path.removePrefix("/api/file/")
                    }
                    val index = idxStr.toIntOrNull()
                    val item = index?.let { filesToServe.getOrNull(it) }
                    if (item == null) {
                        sendJson(output, 404, jsonError("File not found"), allowedOrigin)
                        return
                    }
                    streamFileToClient(output, item, headers["range"], allowedOrigin)
                }

                isUploadInitPath -> {
                    handleUploadInit(input, output, contentLength, authToken, remoteIp, allowedOrigin)
                }

                isUploadChunkPath -> {
                    val idxStr = if (path.startsWith("/api/v1/upload/chunk/")) {
                        path.removePrefix("/api/v1/upload/chunk/")
                    } else {
                        path.removePrefix("/api/upload/chunk/")
                    }
                    handleUploadChunk(idxStr.toIntOrNull(), headers, input, output, contentLength, authToken, remoteIp, allowedOrigin)
                }

                method == "POST" && (path.startsWith("/api/v1/upload/finish/") || path.startsWith("/api/upload/finish/")) -> {
                    val idxStr = if (path.startsWith("/api/v1/upload/finish/")) {
                        path.removePrefix("/api/v1/upload/finish/")
                    } else {
                        path.removePrefix("/api/upload/finish/")
                    }
                    handleUploadFinish(idxStr.toIntOrNull(), input, output, contentLength, authToken, remoteIp, allowedOrigin)
                }

                method == "POST" && (path == "/api/v1/upload/cancel" || path == "/api/upload/cancel") -> {
                    val peer = securityManager.validateToken(authToken, remoteIp)
                    if (peer == null) {
                        sendJson(output, 401, jsonError("Unauthorized"), allowedOrigin)
                        return
                    }
                    markCancelled()
                    onTransferStateChanged(
                        SessionPhase.CANCELLED,
                        totalBytesStreamed.get(),
                        totalDeclaredUploadBytes,
                        0L,
                        "Upload cancelled by sender"
                    )
                    sendJson(output, 200, """{"ok":true}""", allowedOrigin)
                }

                else -> {
                    sendJson(output, 404, jsonError("Not found"), allowedOrigin)
                }
            }
        }
    }

    private fun handleUploadInit(
        input: InputStream,
        output: OutputStream,
        contentLength: Long,
        authToken: String?,
        remoteIp: String,
        allowedOrigin: String?
    ) {
        if (serverMode != "receive") {
            sendJson(output, 405, jsonError("Host is not in receive mode"), allowedOrigin)
            return
        }
        val peer = securityManager.validateToken(authToken, remoteIp)
        if (peer == null || !peer.approved || peer.rejected) {
            sendJson(output, 403, jsonError("Receiver approval pending"), allowedOrigin)
            return
        }
        if (isCancelled.get() || securityManager.isExpired()) {
            sendJson(output, 410, jsonError("Transfer session cancelled or expired"), allowedOrigin)
            return
        }

        val bodyStr = String(readFixedBody(input, contentLength), Charsets.UTF_8)
        @Suppress("UNCHECKED_CAST")
        val root = parseJsonValue(bodyStr) as? Map<String, Any?>
        val reqVer = root?.get("protocolVersion")?.toString() ?: PROTOCOL_VERSION
        if (reqVer.isNotBlank() && reqVer != PROTOCOL_VERSION) {
            sendJson(output, 400, jsonError("Unsupported protocol version: $reqVer"), allowedOrigin)
            return
        }
        @Suppress("UNCHECKED_CAST")
        val filesRaw = root?.get("files") as? List<Map<String, Any?>>
        if (filesRaw.isNullOrEmpty() || filesRaw.size > MAX_UPLOAD_FILES) {
            sendJson(output, 400, jsonError("Declare between 1 and $MAX_UPLOAD_FILES files"), allowedOrigin)
            return
        }

        val parsedItems = mutableListOf<TransferFileItem>()
        var declaredTotal = 0L
        filesRaw.forEachIndexed { idx, entry ->
            val rawName = entry["name"]?.toString() ?: return sendJson(output, 400, jsonError("Missing file name at $idx"), allowedOrigin)
            val cleanName = LocalFileHelper.sanitizeFileName(rawName)
            val sizeVal = (entry["sizeBytes"] as? Number)?.toLong() ?: -1L
            if (sizeVal < 0L) {
                sendJson(output, 400, jsonError("Invalid sizeBytes for $cleanName"), allowedOrigin)
                return
            }
            val mime = entry["mimeType"]?.toString()?.ifBlank { "application/octet-stream" } ?: "application/octet-stream"
            val sha = entry["sha256"]?.toString().orEmpty().trim().lowercase(Locale.US)
            if (sizeVal > 0L && !Regex("^[a-f0-9]{64}$").matches(sha)) {
                sendJson(output, 400, jsonError("Valid SHA-256 checksum required for $cleanName"), allowedOrigin)
                return
            }
            declaredTotal += sizeVal
            val ext = cleanName.substringAfterLast('.', "").lowercase(Locale.US)
            parsedItems.add(
                TransferFileItem(
                    id = "up_$idx",
                    uriString = "",
                    name = cleanName,
                    sizeBytes = sizeVal,
                    mimeType = mime,
                    extension = ext,
                    sha256 = sha
                )
            )
        }

        val available = availableStorageProvider()
        if (declaredTotal + STORAGE_HEADROOM_BYTES > available) {
            sendJson(
                output,
                507,
                jsonError("Insufficient storage on receiver device (needs ${LocalFileHelper.formatBytes(declaredTotal + STORAGE_HEADROOM_BYTES)})"),
                allowedOrigin
            )
            return
        }

        cleanupUploadSlots()
        val tempDir = uploadTempDirProvider()
        if (!tempDir.exists()) tempDir.mkdirs()
        val batchPrefix = System.currentTimeMillis().toString()
        parsedItems.forEachIndexed { idx, item ->
            val partFile = File(tempDir, "up_${batchPrefix}_$idx.part")
            if (partFile.exists()) partFile.delete()
            partFile.createNewFile()
            uploadSlots[idx] = UploadSlotState(index = idx, item = item, partFile = partFile)
        }
        totalDeclaredUploadBytes = declaredTotal
        totalBytesStreamed.set(0L)
        transferStartMs.compareAndSet(0L, System.currentTimeMillis())

        onUploadFilesDeclared(parsedItems)
        onTransferStateChanged(
            SessionPhase.TRANSFERRING,
            0L,
            declaredTotal,
            0L,
            "Receiving ${parsedItems.size} file(s) from ${peer.peerName}"
        )

        sendJson(
            output,
            200,
            """{"protocolVersion":${jsonQuote(PROTOCOL_VERSION)},"ok":true,"fileCount":${parsedItems.size},"maxChunkBytes":$MAX_UPLOAD_CHUNK_BYTES}""",
            allowedOrigin
        )
    }

    private fun handleUploadChunk(
        index: Int?,
        headers: Map<String, String>,
        input: InputStream,
        output: OutputStream,
        contentLength: Long,
        authToken: String?,
        remoteIp: String,
        allowedOrigin: String?
    ) {
        if (serverMode != "receive") {
            sendJson(output, 405, jsonError("Host is not in receive mode"), allowedOrigin)
            return
        }
        val peer = securityManager.validateToken(authToken, remoteIp)
        if (peer == null || !peer.approved || peer.rejected) {
            sendJson(output, 403, jsonError("Receiver approval pending"), allowedOrigin)
            return
        }
        if (isCancelled.get() || securityManager.isExpired()) {
            sendJson(output, 410, jsonError("Transfer cancelled or expired"), allowedOrigin)
            return
        }
        if (isPaused.get()) {
            sendJson(output, 423, jsonError("Transfer paused"), allowedOrigin)
            return
        }
        val slot = index?.let { uploadSlots[it] }
        if (slot == null) {
            sendJson(output, 404, jsonError("Upload file slot not initialized"), allowedOrigin)
            return
        }
        val offset = headers["x-upload-offset"]?.toLongOrNull()
        if (offset == null || offset < 0L) {
            sendJson(output, 400, jsonError("Missing or invalid X-Upload-Offset header"), allowedOrigin)
            return
        }
        if (offset != slot.bytesWritten) {
            sendJson(
                output,
                409,
                """{"error":"Offset mismatch","expectedOffset":${slot.bytesWritten}}""",
                allowedOrigin
            )
            return
        }
        if (slot.bytesWritten + contentLength > slot.item.sizeBytes) {
            sendJson(output, 413, jsonError("Chunk exceeds declared file size"), allowedOrigin)
            return
        }

        if (contentLength > 0L) {
            FileOutputStream(slot.partFile, true).use { fos ->
                val buf = ByteArray(65536)
                var remaining = contentLength
                while (remaining > 0L && !isCancelled.get()) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val read = input.read(buf, 0, toRead)
                    if (read <= 0) {
                        sendJson(output, 400, jsonError("Unexpected EOF during chunk upload"), allowedOrigin)
                        return
                    }
                    fos.write(buf, 0, read)
                    remaining -= read
                    slot.bytesWritten += read
                    val aggregate = totalBytesStreamed.addAndGet(read.toLong())
                    val elapsedSec = ((System.currentTimeMillis() - transferStartMs.get()).coerceAtLeast(200L)) / 1000.0
                    val speed = (aggregate / elapsedSec).toLong()
                    onTransferStateChanged(
                        SessionPhase.TRANSFERRING,
                        aggregate.coerceAtMost(totalDeclaredUploadBytes),
                        totalDeclaredUploadBytes,
                        speed,
                        "Receiving ${slot.item.name}"
                    )
                }
                fos.flush()
            }
        }

        sendJson(
            output,
            200,
            """{"ok":true,"bytesWritten":${slot.bytesWritten},"totalBytes":${slot.item.sizeBytes}}""",
            allowedOrigin
        )
    }

    private fun handleUploadFinish(
        index: Int?,
        input: InputStream,
        output: OutputStream,
        contentLength: Long,
        authToken: String?,
        remoteIp: String,
        allowedOrigin: String?
    ) {
        if (serverMode != "receive") {
            sendJson(output, 405, jsonError("Host is not in receive mode"), allowedOrigin)
            return
        }
        val peer = securityManager.validateToken(authToken, remoteIp)
        if (peer == null || !peer.approved || peer.rejected) {
            sendJson(output, 403, jsonError("Receiver approval pending"), allowedOrigin)
            return
        }
        if (isCancelled.get() || securityManager.isExpired()) {
            sendJson(output, 410, jsonError("Transfer cancelled or expired"), allowedOrigin)
            return
        }
        if (contentLength > 0L) {
            readFixedBody(input, contentLength)
        }
        val slot = index?.let { uploadSlots[it] }
        if (slot == null) {
            sendJson(output, 404, jsonError("Upload file slot not found"), allowedOrigin)
            return
        }
        if (slot.bytesWritten != slot.item.sizeBytes || slot.partFile.length() != slot.item.sizeBytes) {
            runCatching { slot.partFile.delete() }
            sendJson(
                output,
                400,
                jsonError("Incomplete upload for ${slot.item.name} (${slot.partFile.length()} / ${slot.item.sizeBytes} bytes)"),
                allowedOrigin
            )
            return
        }

        val computed = runBlocking { LocalFileHelper.computeFileSha256(slot.partFile) }
        val expected = slot.item.sha256
        if (slot.item.sizeBytes > 0L && (expected.isBlank() || !computed.equals(expected, ignoreCase = true))) {
            runCatching { slot.partFile.delete() }
            onTransferStateChanged(
                SessionPhase.FAILED,
                totalBytesStreamed.get(),
                totalDeclaredUploadBytes,
                0L,
                "SHA-256 verification failed for ${slot.item.name}"
            )
            sendJson(output, 422, jsonError("SHA-256 verification failed for ${slot.item.name}"), allowedOrigin)
            return
        }

        val verifiedItem = slot.item.copy(
            sha256 = computed,
            bytesTransferred = slot.bytesWritten,
            verified = true
        )
        val savedUri = runBlocking { onUploadFileVerified(verifiedItem, slot.partFile) }
        slot.verified = true
        runCatching { slot.partFile.delete() }

        val allDone = uploadSlots.values.all { it.verified }
        if (allDone) {
            onTransferStateChanged(
                SessionPhase.COMPLETED,
                totalDeclaredUploadBytes,
                totalDeclaredUploadBytes,
                0L,
                "All uploaded files verified & saved to Downloads/DropLink"
            )
        }

        sendJson(
            output,
            200,
            """{"ok":true,"verified":true,"sha256":${jsonQuote(computed)},"savedUri":${jsonQuote(savedUri.orEmpty())}}""",
            allowedOrigin
        )
    }

    private fun resolveAllowedOrigin(origin: String?): String? {
        if (origin.isNullOrBlank()) return null
        val uri = runCatching { java.net.URI(origin.trim()) }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        return when {
            scheme == "http" && (host == "localhost" || LocalNetworkMonitor.isPrivateLanIpv4(host)) -> origin
            scheme == "https" && (host.endsWith(".github.io") || host == "localhost" || host == "127.0.0.1") -> origin
            else -> null
        }
    }

    private fun streamFileToClient(
        output: OutputStream,
        item: TransferFileItem,
        rangeHeader: String?,
        allowedOrigin: String?
    ) {
        val totalFileSize = item.sizeBytes
        val totalSessionBytes = filesToServe.sumOf { it.sizeBytes }
        var startByte = 0L
        var endByte = (totalFileSize - 1L).coerceAtLeast(0L)
        var isPartial = false

        if (!rangeHeader.isNullOrBlank()) {
            if (!rangeHeader.startsWith("bytes=")) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            val rangeSpec = rangeHeader.removePrefix("bytes=").trim()
            val dash = rangeSpec.indexOf('-')
            if (dash < 0 || rangeSpec.contains(',')) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            val startStr = rangeSpec.substring(0, dash).trim()
            val endStr = rangeSpec.substring(dash + 1).trim()
            val parsedStart = startStr.toLongOrNull()
            if (parsedStart == null || parsedStart < 0L || (totalFileSize > 0L && parsedStart >= totalFileSize)) {
                sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                return
            }
            startByte = parsedStart
            if (endStr.isNotEmpty()) {
                val parsedEnd = endStr.toLongOrNull()
                if (parsedEnd == null || parsedEnd < startByte) {
                    sendRangeNotSatisfiable(output, totalFileSize, allowedOrigin)
                    return
                }
                endByte = parsedEnd.coerceAtMost((totalFileSize - 1L).coerceAtLeast(0L))
            }
            isPartial = true
        }

        val contentLength = if (totalFileSize == 0L) 0L else (endByte - startByte + 1L).coerceAtLeast(0L)
        transferStartMs.compareAndSet(0L, System.currentTimeMillis())

        val statusLine = if (isPartial) "HTTP/1.1 206 Partial Content" else "HTTP/1.1 200 OK"
        val headerText = buildString {
            append("$statusLine\r\n")
            append("Content-Type: ${item.mimeType.ifBlank { "application/octet-stream" }}\r\n")
            append("Content-Length: $contentLength\r\n")
            append("Accept-Ranges: bytes\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Referrer-Policy: no-referrer\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
                append("Access-Control-Expose-Headers: Content-Range, Content-Length, X-File-SHA256\r\n")
            }
            if (isPartial) {
                append("Content-Range: bytes $startByte-$endByte/$totalFileSize\r\n")
            }
            append("Content-Disposition: attachment; filename=\"${item.name.replace("\"", "_")}\"\r\n")
            if (item.sha256.isNotEmpty()) {
                append("X-File-SHA256: ${item.sha256}\r\n")
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(headerText.toByteArray(Charsets.UTF_8))

        if (contentLength > 0L) {
            openContentStream(item.uriString)?.use { rawIn ->
                var skipped = 0L
                val skipBuf = ByteArray(16384)
                while (skipped < startByte) {
                    val toSkip = minOf(skipBuf.size.toLong(), startByte - skipped).toInt()
                    val r = rawIn.read(skipBuf, 0, toSkip)
                    if (r <= 0) break
                    skipped += r
                }

                val buf = ByteArray(chunkSizeBytes.coerceIn(65536, 512 * 1024))
                var remaining = contentLength
                var lastReportMs = 0L
                while (remaining > 0L && !isCancelled.get() && !isPaused.get()) {
                    val toRead = minOf(buf.size.toLong(), remaining).toInt()
                    val read = rawIn.read(buf, 0, toRead)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    remaining -= read
                    val totalSent = totalBytesStreamed.addAndGet(read.toLong())
                    val now = System.currentTimeMillis()
                    if (now - lastReportMs >= 200L || remaining == 0L) {
                        lastReportMs = now
                        val elapsedSec = ((now - transferStartMs.get()).coerceAtLeast(200L)) / 1000.0
                        val speed = (totalSent / elapsedSec).toLong()
                        onTransferStateChanged(
                            SessionPhase.TRANSFERRING,
                            totalSent.coerceAtMost(totalSessionBytes),
                            totalSessionBytes,
                            speed,
                            "Sending ${item.name}"
                        )
                    }
                }
            }
        }
        output.flush()
    }

    private fun sendRangeNotSatisfiable(output: OutputStream, totalSize: Long, allowedOrigin: String?) {
        val body = jsonError("Requested range not satisfiable").toByteArray(Charsets.UTF_8)
        val header = buildString {
            append("HTTP/1.1 416 Range Not Satisfiable\r\n")
            append("Content-Type: application/json; charset=utf-8\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Content-Range: bytes */$totalSize\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(Charsets.UTF_8))
        output.write(body)
        output.flush()
    }

    private fun sendJson(output: OutputStream, code: Int, jsonString: String, allowedOrigin: String?) {
        sendResponse(output, code, "application/json; charset=utf-8", jsonString.toByteArray(Charsets.UTF_8), allowedOrigin)
    }

    private fun jsonError(message: String): String = """{"error":${jsonQuote(message)}}"""

    private fun jsonQuote(value: String): String = buildString(value.length + 2) {
        append('"')
        for (ch in value) {
            when (ch) {
                '"' -> append("\\\"")
                '\\' -> append("\\\\")
                '\b' -> append("\\b")
                '\u000C' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> if (ch.code < 0x20) {
                    append(String.format("\\u%04x", ch.code))
                } else {
                    append(ch)
                }
            }
        }
        append('"')
    }

    private fun parseSimpleJsonObject(raw: String): Map<String, String>? {
        val trimmed = raw.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
        val result = mutableMapOf<String, String>()
        var i = 1
        val len = trimmed.length - 1

        fun skipWs() {
            while (i < len && trimmed[i].isWhitespace()) i++
        }

        fun readString(): String? {
            if (i >= len || trimmed[i] != '"') return null
            i++
            val sb = StringBuilder()
            while (i < len) {
                val c = trimmed[i++]
                when {
                    c == '"' -> return sb.toString()
                    c == '\\' && i < len -> {
                        when (val esc = trimmed[i++]) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            else -> sb.append(esc)
                        }
                    }
                    else -> sb.append(c)
                }
            }
            return null
        }

        skipWs()
        while (i < len) {
            val key = readString() ?: return null
            skipWs()
            if (i >= len || trimmed[i] != ':') return null
            i++
            skipWs()
            if (i < len && trimmed[i] == '"') {
                val value = readString() ?: return null
                result[key] = value
            } else {
                val start = i
                while (i < len && trimmed[i] != ',') i++
                result[key] = trimmed.substring(start, i).trim()
            }
            skipWs()
            if (i < len) {
                if (trimmed[i] == ',') {
                    i++
                    skipWs()
                } else {
                    return null
                }
            }
        }
        return result
    }

    private fun parseJsonValue(raw: String): Any? {
        val src = raw.trim()
        var idx = 0

        fun skipWs() {
            while (idx < src.length && src[idx].isWhitespace()) idx++
        }

        fun parseString(): String? {
            if (idx >= src.length || src[idx] != '"') return null
            idx++
            val sb = StringBuilder()
            while (idx < src.length) {
                val c = src[idx++]
                when {
                    c == '"' -> return sb.toString()
                    c == '\\' && idx < src.length -> {
                        when (val esc = src[idx++]) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (idx + 4 <= src.length) {
                                    val code = src.substring(idx, idx + 4).toIntOrNull(16) ?: return null
                                    sb.append(code.toChar())
                                    idx += 4
                                } else return null
                            }
                            else -> sb.append(esc)
                        }
                    }
                    else -> sb.append(c)
                }
            }
            return null
        }

        fun parseAny(): Any? {
            skipWs()
            if (idx >= src.length) return null
            return when (src[idx]) {
                '{' -> {
                    idx++
                    val map = linkedMapOf<String, Any?>()
                    skipWs()
                    if (idx < src.length && src[idx] == '}') {
                        idx++
                        return map
                    }
                    while (idx < src.length) {
                        skipWs()
                        val key = parseString() ?: return null
                        skipWs()
                        if (idx >= src.length || src[idx] != ':') return null
                        idx++
                        val value = parseAny()
                        map[key] = value
                        skipWs()
                        if (idx < src.length && src[idx] == ',') {
                            idx++
                        } else if (idx < src.length && src[idx] == '}') {
                            idx++
                            return map
                        } else {
                            return null
                        }
                    }
                    null
                }
                '[' -> {
                    idx++
                    val list = mutableListOf<Any?>()
                    skipWs()
                    if (idx < src.length && src[idx] == ']') {
                        idx++
                        return list
                    }
                    while (idx < src.length) {
                        list.add(parseAny())
                        skipWs()
                        if (idx < src.length && src[idx] == ',') {
                            idx++
                        } else if (idx < src.length && src[idx] == ']') {
                            idx++
                            return list
                        } else {
                            return null
                        }
                    }
                    null
                }
                '"' -> parseString()
                't' -> if (src.startsWith("true", idx)) { idx += 4; true } else null
                'f' -> if (src.startsWith("false", idx)) { idx += 5; false } else null
                'n' -> if (src.startsWith("null", idx)) { idx += 4; null } else null
                else -> {
                    val start = idx
                    while (idx < src.length && (src[idx].isDigit() || src[idx] in listOf('-', '+', '.', 'e', 'E'))) {
                        idx++
                    }
                    val token = src.substring(start, idx)
                    if (token.isEmpty()) return null
                    token.toLongOrNull() ?: token.toDoubleOrNull()
                }
            }
        }

        val parsed = parseAny()
        skipWs()
        return if (idx == src.length) parsed else null
    }

    private fun sendResponse(
        output: OutputStream,
        code: Int,
        contentType: String,
        body: ByteArray,
        allowedOrigin: String?,
        allowPrivateNetwork: Boolean = false
    ) {
        val reason = when (code) {
            200 -> "OK"
            204 -> "No Content"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            403 -> "Forbidden"
            404 -> "Not Found"
            405 -> "Method Not Allowed"
            409 -> "Conflict"
            410 -> "Gone"
            413 -> "Payload Too Large"
            416 -> "Range Not Satisfiable"
            422 -> "Unprocessable Content"
            423 -> "Locked"
            429 -> "Too Many Requests"
            507 -> "Insufficient Storage"
            else -> "Error"
        }
        val header = buildString {
            append("HTTP/1.1 $code $reason\r\n")
            append("Content-Type: $contentType\r\n")
            append("Content-Length: ${body.size}\r\n")
            append("Cache-Control: no-store\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Referrer-Policy: no-referrer\r\n")
            if (allowedOrigin != null) {
                append("Access-Control-Allow-Origin: $allowedOrigin\r\n")
                append("Vary: Origin\r\n")
                append("Access-Control-Allow-Headers: Authorization, Content-Type, Range, X-Upload-Offset\r\n")
                append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n")
                append("Access-Control-Expose-Headers: Content-Range, Content-Length, X-File-SHA256\r\n")
                if (allowPrivateNetwork) {
                    append("Access-Control-Allow-Private-Network: true\r\n")
                }
            }
            append("Connection: close\r\n\r\n")
        }
        output.write(header.toByteArray(Charsets.UTF_8))
        if (body.isNotEmpty()) output.write(body)
        output.flush()
    }

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) {
                if (sb.isNotEmpty() && sb[sb.length - 1] == '\r') {
                    sb.deleteCharAt(sb.length - 1)
                }
                return sb.toString()
            }
            sb.append(b.toChar())
            if (sb.length > 8192) return sb.toString()
        }
    }

    private fun readFixedBody(input: InputStream, length: Long): ByteArray {
        if (length <= 0L) return ByteArray(0)
        val target = length.toInt()
        val data = ByteArray(target)
        var offset = 0
        while (offset < target) {
            val read = input.read(data, offset, target - offset)
            if (read <= 0) break
            offset += read
        }
        return if (offset == target) data else data.copyOf(offset)
    }
}
