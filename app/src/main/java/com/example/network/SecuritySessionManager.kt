package com.example.network

import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap

data class PeerAuthInfo(
    val peerId: String,
    val peerName: String,
    val peerPlatform: String,
    val remoteIp: String,
    val token: String,
    val approved: Boolean = false,
    val rejected: Boolean = false,
    val createdAtMs: Long = System.currentTimeMillis()
)

sealed class CodeAuthResult {
    data class Success(val peer: PeerAuthInfo) : CodeAuthResult()
    data class InvalidCode(val remainingAttempts: Int) : CodeAuthResult()
    data class RateLimited(val retryAfterSeconds: Long) : CodeAuthResult()
    data object Expired : CodeAuthResult()
    data object NoActiveSession : CodeAuthResult()
}

class SecuritySessionManager(
    private val clock: () -> Long = { System.currentTimeMillis() }
) {
    private val random = SecureRandom()

    @Volatile
    var sessionId: String = ""
        private set

    @Volatile
    private var secretCode: String = ""

    @Volatile
    var createdAtMs: Long = 0L
        private set

    @Volatile
    var expiresAtMs: Long = 0L
        private set

    @Volatile
    var isActive: Boolean = false
        private set

    @Volatile
    private var previousSecretCode: String = ""

    private val tokens = ConcurrentHashMap<String, PeerAuthInfo>()
    private val failedAttemptsByIp = ConcurrentHashMap<String, MutableList<Long>>()
    private val lockedUntilByIp = ConcurrentHashMap<String, Long>()

    companion object {
        const val CODE_EXPIRY_MS = 10 * 60 * 1000L // 10 minutes
        private const val RATE_LIMIT_WINDOW_MS = 60_000L
        private const val MAX_FAILED_ATTEMPTS = 5
        private const val LOCKOUT_DURATION_MS = 60_000L
        private const val MAX_PEERS_PER_SESSION = 8
    }

    @Synchronized
    fun createNewSession(): Pair<String, String> {
        val prev = secretCode
        clearSession()
        if (prev.isNotEmpty()) previousSecretCode = prev
        val idBytes = ByteArray(18)
        random.nextBytes(idBytes)
        sessionId = Base64.getUrlEncoder().withoutPadding().encodeToString(idBytes)
        var candidate: String
        do {
            candidate = String.format("%06d", random.nextInt(1_000_000))
        } while (candidate == previousSecretCode)
        secretCode = candidate
        previousSecretCode = candidate
        val now = clock()
        createdAtMs = now
        expiresAtMs = now + CODE_EXPIRY_MS
        isActive = true
        return sessionId to secretCode
    }

    fun getSecretCodeForUi(): String = if (isActive && !isExpired()) secretCode else ""

    fun remainingExpirySeconds(): Long {
        if (!isActive) return 0L
        val diff = expiresAtMs - clock()
        return (diff / 1000L).coerceAtLeast(0L)
    }

    fun isExpired(): Boolean {
        if (!isActive) return true
        return clock() >= expiresAtMs
    }

    @Synchronized
    fun authenticatePeer(
        submittedCode: String,
        peerName: String,
        peerPlatform: String,
        remoteIp: String,
        expectedSessionId: String? = null
    ): CodeAuthResult {
        if (!isActive) return CodeAuthResult.NoActiveSession
        val sidCheck = expectedSessionId?.trim().orEmpty()
        if (sidCheck.isNotEmpty() && !sessionId.startsWith(sidCheck)) {
            return CodeAuthResult.NoActiveSession
        }
        val now = clock()
        if (now >= expiresAtMs) {
            clearSession()
            return CodeAuthResult.Expired
        }

        val lockedUntil = lockedUntilByIp[remoteIp] ?: 0L
        if (now < lockedUntil) {
            val retrySec = ((lockedUntil - now + 999L) / 1000L).coerceAtLeast(1L)
            return CodeAuthResult.RateLimited(retrySec)
        }

        val normalizedCode = submittedCode.trim()
        val expectedBytes = secretCode.toByteArray(Charsets.UTF_8)
        val actualBytes = normalizedCode.toByteArray(Charsets.UTF_8)
        val matches = expectedBytes.size == actualBytes.size &&
            MessageDigest.isEqual(expectedBytes, actualBytes)

        if (!matches) {
            val attempts = failedAttemptsByIp.getOrPut(remoteIp) { mutableListOf() }
            attempts.removeAll { now - it > RATE_LIMIT_WINDOW_MS }
            attempts.add(now)
            return if (attempts.size >= MAX_FAILED_ATTEMPTS) {
                lockedUntilByIp[remoteIp] = now + LOCKOUT_DURATION_MS
                attempts.clear()
                CodeAuthResult.RateLimited(LOCKOUT_DURATION_MS / 1000L)
            } else {
                CodeAuthResult.InvalidCode(MAX_FAILED_ATTEMPTS - attempts.size)
            }
        }

        failedAttemptsByIp.remove(remoteIp)
        lockedUntilByIp.remove(remoteIp)

        // Bound active peer state to prevent memory exhaustion
        if (tokens.size >= MAX_PEERS_PER_SESSION) {
            val oldest = tokens.entries.minByOrNull { it.value.createdAtMs }?.key
            if (oldest != null) tokens.remove(oldest)
        }

        val tokenBytes = ByteArray(24)
        random.nextBytes(tokenBytes)
        val token = Base64.getUrlEncoder().withoutPadding().encodeToString(tokenBytes)
        val peerIdBytes = ByteArray(9)
        random.nextBytes(peerIdBytes)
        val peerId = Base64.getUrlEncoder().withoutPadding().encodeToString(peerIdBytes)

        val info = PeerAuthInfo(
            peerId = peerId,
            peerName = peerName.trim().take(40).ifEmpty { "Local Device" },
            peerPlatform = peerPlatform.trim().take(24).ifEmpty { "Unknown" },
            remoteIp = remoteIp,
            token = token,
            approved = false,
            rejected = false,
            createdAtMs = now
        )
        tokens[token] = info
        return CodeAuthResult.Success(info)
    }

    fun validateToken(token: String?, remoteIp: String? = null): PeerAuthInfo? {
        if (!isActive || isExpired() || token.isNullOrBlank()) return null
        val peer = tokens[token] ?: return null
        if (peer.rejected) return null
        if (remoteIp != null && peer.remoteIp != remoteIp) return null
        return peer
    }

    fun approvePeer(peerId: String): PeerAuthInfo? {
        val entry = tokens.values.firstOrNull { it.peerId == peerId } ?: return null
        val updated = entry.copy(approved = true, rejected = false)
        tokens[entry.token] = updated
        return updated
    }

    fun rejectPeer(peerId: String): PeerAuthInfo? {
        val entry = tokens.values.firstOrNull { it.peerId == peerId } ?: return null
        val updated = entry.copy(approved = false, rejected = true)
        tokens[entry.token] = updated
        return updated
    }

    @Synchronized
    fun clearSession() {
        isActive = false
        sessionId = ""
        secretCode = ""
        createdAtMs = 0L
        expiresAtMs = 0L
        tokens.clear()
        failedAttemptsByIp.clear()
        lockedUntilByIp.clear()
    }
}
