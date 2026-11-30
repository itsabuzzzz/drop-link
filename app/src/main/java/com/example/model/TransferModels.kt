package com.example.model

enum class TransferRole {
    SENDER,
    RECEIVER
}

enum class SessionPhase {
    IDLE,
    PREPARING,
    WAITING_FOR_RECEIVER,
    APPROVAL_PENDING,
    TRANSFERRING,
    PAUSED,
    COMPLETED,
    FAILED,
    CANCELLED,
    EXPIRED
}

enum class TransferDirection {
    SENT,
    RECEIVED
}

enum class ThemePreference {
    SYSTEM,
    LIGHT,
    DARK
}

data class TransferFileItem(
    val id: String,
    val uriString: String,
    val name: String,
    val sizeBytes: Long,
    val mimeType: String,
    val extension: String,
    val sha256: String = "",
    val bytesTransferred: Long = 0L,
    val verified: Boolean = false
)

data class DiscoveredDevice(
    val serviceName: String,
    val deviceName: String,
    val deviceType: String,
    val host: String,
    val port: Int,
    val sessionId: String = "",
    val mode: String = "send",
    val lastSeenMs: Long = System.currentTimeMillis()
)

data class LocalNetworkStatus(
    val isWifiConnected: Boolean = false,
    val isHotspotOrLan: Boolean = false,
    val localIpAddress: String? = null,
    val networkLabel: String = "Not Connected",
    val diagnosticNote: String = "Connect both devices to the same Wi-Fi network or mobile hotspot."
)

data class PendingPeerRequest(
    val peerId: String,
    val peerName: String,
    val peerPlatform: String,
    val remoteIp: String,
    val requestedAtMs: Long = System.currentTimeMillis()
)

data class TransferProgressState(
    val phase: SessionPhase = SessionPhase.IDLE,
    val currentFileIndex: Int = 0,
    val currentFileName: String = "",
    val totalFiles: Int = 0,
    val bytesTransferred: Long = 0L,
    val totalBytes: Long = 0L,
    val speedBytesPerSec: Long = 0L,
    val etaSeconds: Long? = null,
    val statusMessage: String = "",
    val errorMessage: String? = null
) {
    val progressFraction: Float
        get() = if (totalBytes > 0L) {
            (bytesTransferred.toDouble() / totalBytes.toDouble()).toFloat().coerceIn(0f, 1f)
        } else 0f

    val progressPercent: Int
        get() = (progressFraction * 100f).toInt().coerceIn(0, 100)
}

data class AppSettings(
    val deviceName: String = android.os.Build.MODEL ?: "Android Device",
    val themePreference: ThemePreference = ThemePreference.SYSTEM,
    val notificationsEnabled: Boolean = true,
    val soundFeedbackEnabled: Boolean = true,
    val hapticFeedbackEnabled: Boolean = true,
    val chunkSizeKb: Int = 256
)

data class TransferRecord(
    val id: Long = 0L,
    val direction: TransferDirection,
    val fileName: String,
    val mimeType: String,
    val fileSizeBytes: Long,
    val localUri: String,
    val peerName: String,
    val sha256: String,
    val verified: Boolean,
    val status: String,
    val timestampMs: Long
)

data class QrConnectionPayload(
    val host: String,
    val port: Int,
    val code: String,
    val sessionId: String = "",
    val mode: String = "send",
    val expiresAtMs: Long? = null,
    val capabilities: List<String> = emptyList(),
    val rawUrl: String = ""
)
