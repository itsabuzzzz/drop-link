package com.example.viewmodel

import android.app.Application
import android.graphics.Bitmap
import android.media.AudioManager
import android.media.ToneGenerator
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.DropLinkDatabase
import com.example.data.LocalFileHelper
import com.example.data.SettingsRepository
import com.example.data.TransferHistoryRepository
import com.example.model.AppSettings
import com.example.model.DiscoveredDevice
import com.example.model.LocalNetworkStatus
import com.example.model.PendingPeerRequest
import com.example.model.SessionPhase
import com.example.model.ThemePreference
import com.example.model.TransferDirection
import com.example.model.TransferFileItem
import com.example.model.TransferProgressState
import com.example.model.TransferRecord
import com.example.network.ClientConnectResult
import com.example.network.LocalNetworkMonitor
import com.example.network.LocalTransferClient
import com.example.network.LocalTransferServer
import com.example.network.NsdDiscoveryManager
import com.example.network.SecuritySessionManager
import com.example.qr.QrCodeHelper
import com.example.service.TransferForegroundService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

data class SendUiState(
    val selectedFiles: List<TransferFileItem> = emptyList(),
    val isHashingFiles: Boolean = false,
    val sessionId: String = "",
    val secretCode: String = "",
    val hostIp: String = "",
    val listenPort: Int = 0,
    val expiresAtMs: Long = 0L,
    val localShareUrl: String = "",
    val qrBitmap: Bitmap? = null,
    val remainingExpirySec: Long = 0L,
    val pendingPeers: List<PendingPeerRequest> = emptyList(),
    val approvedPeerName: String? = null,
    val connectedPeerPlatform: String? = null,
    val connectedPeerIp: String? = null,
    val progress: TransferProgressState = TransferProgressState()
)

data class ReceiveHostUiState(
    val active: Boolean = false,
    val sessionId: String = "",
    val secretCode: String = "",
    val hostIp: String = "",
    val listenPort: Int = 0,
    val expiresAtMs: Long = 0L,
    val localUrl: String = "",
    val qrBitmap: Bitmap? = null,
    val remainingExpirySec: Long = 0L,
    val pendingPeers: List<PendingPeerRequest> = emptyList(),
    val approvedPeerName: String? = null,
    val connectedPeerPlatform: String? = null,
    val connectedPeerIp: String? = null
)

data class ReceiveUiState(
    val hostInput: String = "",
    val portInput: String = "53318",
    val codeInput: String = "",
    val isConnecting: Boolean = false,
    val isWaitingApproval: Boolean = false,
    val senderName: String = "",
    val authToken: String = "",
    val sessionKey: String = "",
    val previewFiles: List<TransferFileItem> = emptyList(),
    val receivedFiles: List<TransferFileItem> = emptyList(),
    val progress: TransferProgressState = TransferProgressState(),
    val errorMessage: String? = null,
    val isClientIsolationHint: Boolean = false,
    val receiveHost: ReceiveHostUiState = ReceiveHostUiState()
)

class DropLinkViewModel(application: Application) : AndroidViewModel(application) {

    private val appContext = application.applicationContext
    private val settingsRepo = SettingsRepository(appContext)
    private val historyRepo = TransferHistoryRepository(
        DropLinkDatabase.getInstance(appContext).transferHistoryDao()
    )

    val networkMonitor = LocalNetworkMonitor(appContext)
    val nsdDiscovery = NsdDiscoveryManager(appContext)
    private val securityManager = SecuritySessionManager()
    private val receiveSecurityManager = SecuritySessionManager()
    private val transferClient = LocalTransferClient(appContext)

    val settings: StateFlow<AppSettings> = settingsRepo.settingsFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), AppSettings())

    val historyRecords: StateFlow<List<TransferRecord>> = historyRepo.historyRecords
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val networkStatus: StateFlow<LocalNetworkStatus> = networkMonitor.status
    val discoveredDevices: StateFlow<List<DiscoveredDevice>> = nsdDiscovery.discoveredDevices
    val discoveryStatus: StateFlow<String> = nsdDiscovery.discoveryStatus

    private val _sendState = MutableStateFlow(SendUiState())
    val sendState: StateFlow<SendUiState> = _sendState.asStateFlow()

    private val _receiveState = MutableStateFlow(ReceiveUiState())
    val receiveState: StateFlow<ReceiveUiState> = _receiveState.asStateFlow()

    private var expiryTimerJob: Job? = null
    private var receiveHostExpiryJob: Job? = null
    private var receiverPollJob: Job? = null
    private var receiverDownloadJob: Job? = null
    private val rxPauseFlag = AtomicBoolean(false)
    private val rxCancelFlag = AtomicBoolean(false)

    private val transferServer = LocalTransferServer(
        context = appContext,
        securityManager = securityManager,
        onPeerAuthRequested = { req ->
            playFeedbackChime()
            _sendState.update { st ->
                st.copy(pendingPeers = st.pendingPeers + req)
            }
        },
        onTransferStateChanged = { phase, done, total, speed, msg ->
            handleServerTransferProgress(phase, done, total, speed, msg)
        }
    )

    private val receiveHostServer = LocalTransferServer(
        context = appContext,
        securityManager = receiveSecurityManager,
        onPeerAuthRequested = { req ->
            playFeedbackChime()
            _receiveState.update { st ->
                st.copy(
                    receiveHost = st.receiveHost.copy(
                        pendingPeers = st.receiveHost.pendingPeers + req
                    )
                )
            }
        },
        onTransferStateChanged = { phase, done, total, speed, msg ->
            handleReceiveHostProgress(phase, done, total, speed, msg)
        },
        onUploadFilesDeclared = { files ->
            _receiveState.update { st ->
                st.copy(
                    previewFiles = files,
                    progress = st.progress.copy(
                        totalFiles = files.size,
                        totalBytes = files.sumOf { it.sizeBytes }
                    )
                )
            }
        },
        onUploadFileVerified = { verifiedItem, partFile ->
            val savedUri = LocalFileHelper.saveVerifiedFileToDownloads(
                context = appContext,
                tempFile = partFile,
                requestedName = verifiedItem.name,
                mimeType = verifiedItem.mimeType
            )
            val savedItem = verifiedItem.copy(uriString = savedUri.toString(), verified = true)
            val peerName = _receiveState.value.receiveHost.approvedPeerName ?: "Web Sender"
            historyRepo.addRecord(
                TransferRecord(
                    direction = TransferDirection.RECEIVED,
                    fileName = savedItem.name,
                    mimeType = savedItem.mimeType,
                    fileSizeBytes = savedItem.sizeBytes,
                    localUri = savedItem.uriString,
                    peerName = peerName,
                    sha256 = savedItem.sha256,
                    verified = true,
                    status = "Verified",
                    timestampMs = System.currentTimeMillis()
                )
            )
            _receiveState.update { st ->
                st.copy(receivedFiles = st.receivedFiles + savedItem)
            }
            savedItem.uriString
        }
    )

    init {
        LocalFileHelper.cleanupAllTempParts(appContext)
        networkMonitor.startMonitoring()
        nsdDiscovery.startDiscovery()
        viewModelScope.launch {
            TransferForegroundService.cancelEvents.collect {
                cancelActiveSendTransfer()
                cancelActiveReceiveTransfer()
            }
        }
        viewModelScope.launch {
            networkStatus.collect { net ->
                handleNetworkStatusChanged(net)
            }
        }
    }

    private fun handleNetworkStatusChanged(net: LocalNetworkStatus) {
        val send = _sendState.value
        val sendPhase = send.progress.phase
        if (send.secretCode.isNotEmpty() &&
            (sendPhase == SessionPhase.WAITING_FOR_RECEIVER ||
                sendPhase == SessionPhase.APPROVAL_PENDING ||
                sendPhase == SessionPhase.TRANSFERRING ||
                sendPhase == SessionPhase.PAUSED)
        ) {
            if (!net.isWifiConnected || net.localIpAddress == null) {
                expiryTimerJob?.cancel()
                transferServer.markCancelled()
                transferServer.stop()
                nsdDiscovery.unregisterService()
                securityManager.clearSession()
                TransferForegroundService.stop(appContext)
                _sendState.update {
                    it.copy(
                        sessionId = "",
                        secretCode = "",
                        hostIp = "",
                        listenPort = 0,
                        expiresAtMs = 0L,
                        localShareUrl = "",
                        qrBitmap = null,
                        remainingExpirySec = 0L,
                        pendingPeers = emptyList(),
                        progress = TransferProgressState(
                            phase = SessionPhase.FAILED,
                            errorMessage = "Wi-Fi disconnected. Direct LAN connection unavailable."
                        )
                    )
                }
            } else if (sendPhase == SessionPhase.WAITING_FOR_RECEIVER &&
                send.hostIp.isNotEmpty() &&
                net.localIpAddress != send.hostIp &&
                LocalNetworkMonitor.isBroadcastableLanIpv4(net.localIpAddress)
            ) {
                val newIp = net.localIpAddress
                val currentSettings = settings.value
                val newPort = runCatching {
                    transferServer.start(
                        bindIp = newIp,
                        deviceName = currentSettings.deviceName,
                        files = send.selectedFiles,
                        chunkSizeKb = currentSettings.chunkSizeKb
                    )
                }.getOrDefault(0)
                if (newPort > 0) {
                    nsdDiscovery.registerService(currentSettings.deviceName, newPort, send.sessionId, "send")
                    val shareUrl = QrCodeHelper.buildSessionUrl(
                        host = newIp,
                        port = newPort,
                        code = send.secretCode,
                        sessionId = send.sessionId,
                        expiresAtMs = securityManager.expiresAtMs
                    )
                    val qr = QrCodeHelper.generateQrBitmap(shareUrl)
                    _sendState.update {
                        it.copy(
                            hostIp = newIp,
                            listenPort = newPort,
                            localShareUrl = shareUrl,
                            qrBitmap = qr,
                            progress = it.progress.copy(
                                statusMessage = "Network changed — waiting on $newIp:$newPort"
                            )
                        )
                    }
                }
            }
        }

        val rxHost = _receiveState.value.receiveHost
        val rxPhase = _receiveState.value.progress.phase
        if (rxHost.active) {
            if (!net.isWifiConnected || net.localIpAddress == null) {
                stopReceiveHostSession()
                _receiveState.update {
                    it.copy(errorMessage = "Wi-Fi disconnected. Direct LAN connection unavailable.")
                }
            } else if (rxPhase != SessionPhase.TRANSFERRING &&
                rxHost.hostIp.isNotEmpty() &&
                net.localIpAddress != rxHost.hostIp &&
                LocalNetworkMonitor.isBroadcastableLanIpv4(net.localIpAddress)
            ) {
                val newIp = net.localIpAddress
                val currentSettings = settings.value
                val newPort = runCatching {
                    receiveHostServer.startReceiveHost(
                        bindIp = newIp,
                        deviceName = currentSettings.deviceName,
                        chunkSizeKb = currentSettings.chunkSizeKb
                    )
                }.getOrDefault(0)
                if (newPort > 0) {
                    nsdDiscovery.registerService(currentSettings.deviceName, newPort, rxHost.sessionId, "receive")
                    val url = QrCodeHelper.buildSessionUrl(
                        host = newIp,
                        port = newPort,
                        code = rxHost.secretCode,
                        sessionId = rxHost.sessionId,
                        mode = "receive",
                        expiresAtMs = receiveSecurityManager.expiresAtMs
                    )
                    val qr = QrCodeHelper.generateQrBitmap(url)
                    _receiveState.update { st ->
                        st.copy(
                            receiveHost = st.receiveHost.copy(
                                hostIp = newIp,
                                listenPort = newPort,
                                localUrl = url,
                                qrBitmap = qr
                            )
                        )
                    }
                }
            }
        }
    }

    fun refreshNetwork() {
        networkMonitor.refresh()
        nsdDiscovery.startDiscovery()
    }

    // --- Send Flow ---

    fun addSelectedFiles(uris: List<Uri>) {
        if (uris.isEmpty()) return
        viewModelScope.launch(Dispatchers.IO) {
            _sendState.update { it.copy(isHashingFiles = true) }
            val existing = _sendState.value.selectedFiles.toMutableList()
            for (uri in uris) {
                if (existing.any { it.uriString == uri.toString() }) continue
                val inspected = LocalFileHelper.inspectUri(appContext, uri) ?: continue
                val sha = runCatching { LocalFileHelper.computeSha256(appContext, uri) }.getOrDefault("")
                existing.add(inspected.copy(sha256 = sha))
            }
            _sendState.update { it.copy(selectedFiles = existing, isHashingFiles = false) }
        }
    }

    fun removeSelectedFile(id: String) {
        _sendState.update { st ->
            st.copy(selectedFiles = st.selectedFiles.filterNot { it.id == id })
        }
    }

    fun clearSelectedFiles() {
        _sendState.update { st ->
            st.copy(selectedFiles = emptyList())
        }
    }

    fun createSendSession() {
        val files = _sendState.value.selectedFiles
        if (files.isEmpty()) return
        networkMonitor.refresh()
        createSendSessionForNetwork(networkStatus.value)
    }

    internal fun createSendSessionForNetwork(net: LocalNetworkStatus) {
        val files = _sendState.value.selectedFiles
        if (files.isEmpty()) return
        val ip = net.localIpAddress
        if (!net.isWifiConnected || ip == null || !LocalNetworkMonitor.isBroadcastableLanIpv4(ip)) {
            expiryTimerJob?.cancel()
            transferServer.stop()
            nsdDiscovery.unregisterService()
            securityManager.clearSession()
            _sendState.update {
                it.copy(
                    sessionId = "",
                    secretCode = "",
                    hostIp = "",
                    listenPort = 0,
                    expiresAtMs = 0L,
                    localShareUrl = "",
                    qrBitmap = null,
                    remainingExpirySec = 0L,
                    progress = TransferProgressState(
                        phase = SessionPhase.FAILED,
                        errorMessage = "Not connected to Wi-Fi or local hotspot. Connect both devices to the same Wi-Fi first."
                    )
                )
            }
            return
        }

        // Stop active receive host if running so preferred port 53318 is available
        if (_receiveState.value.receiveHost.active) {
            stopReceiveHostSession()
        }

        val (sessionId, code) = securityManager.createNewSession()
        val currentSettings = settings.value
        val port = transferServer.start(
            bindIp = ip,
            deviceName = currentSettings.deviceName,
            files = files,
            chunkSizeKb = currentSettings.chunkSizeKb
        )
        nsdDiscovery.registerService(currentSettings.deviceName, port, sessionId, "send")

        val expiresAtMs = securityManager.expiresAtMs
        val shareUrl = QrCodeHelper.buildSessionUrl(
            host = ip,
            port = port,
            code = code,
            sessionId = sessionId,
            expiresAtMs = expiresAtMs
        )
        val qrBitmap = QrCodeHelper.generateQrBitmap(shareUrl)
        val totalBytes = files.sumOf { it.sizeBytes }

        _sendState.update {
            it.copy(
                sessionId = sessionId,
                secretCode = code,
                hostIp = ip,
                listenPort = port,
                expiresAtMs = expiresAtMs,
                localShareUrl = shareUrl,
                qrBitmap = qrBitmap,
                remainingExpirySec = securityManager.remainingExpirySeconds(),
                pendingPeers = emptyList(),
                approvedPeerName = null,
                connectedPeerPlatform = null,
                connectedPeerIp = null,
                progress = TransferProgressState(
                    phase = SessionPhase.WAITING_FOR_RECEIVER,
                    totalFiles = files.size,
                    totalBytes = totalBytes,
                    statusMessage = "Waiting for receiver on local Wi-Fi ($ip:$port)"
                )
            )
        }
        startExpiryCountdown()
    }

    fun approvePeer(peerId: String) {
        val approved = securityManager.approvePeer(peerId) ?: return
        _sendState.update { st ->
            st.copy(
                pendingPeers = st.pendingPeers.filterNot { it.peerId == peerId },
                approvedPeerName = approved.peerName,
                connectedPeerPlatform = approved.peerPlatform,
                connectedPeerIp = approved.remoteIp,
                progress = st.progress.copy(
                    phase = SessionPhase.APPROVAL_PENDING,
                    statusMessage = "Connected to ${approved.peerName}. Waiting for receiver acceptance..."
                )
            )
        }
        if (settings.value.notificationsEnabled) {
            TransferForegroundService.updateProgress(
                appContext,
                "DropLink Sending to ${approved.peerName}",
                "Waiting for receiver to accept files...",
                0,
                indeterminate = true
            )
        }
    }

    fun denyPeer(peerId: String) {
        securityManager.rejectPeer(peerId)
        _sendState.update { st ->
            st.copy(pendingPeers = st.pendingPeers.filterNot { it.peerId == peerId })
        }
    }

    fun toggleSendPause() {
        val phase = _sendState.value.progress.phase
        if (phase == SessionPhase.TRANSFERRING) {
            transferServer.setPaused(true)
            _sendState.update {
                it.copy(progress = it.progress.copy(phase = SessionPhase.PAUSED, statusMessage = "Transfer paused"))
            }
        } else if (phase == SessionPhase.PAUSED) {
            transferServer.setPaused(false)
            _sendState.update {
                it.copy(progress = it.progress.copy(phase = SessionPhase.TRANSFERRING, statusMessage = "Resuming transfer..."))
            }
        }
    }

    fun cancelActiveSendTransfer() {
        expiryTimerJob?.cancel()
        transferServer.markCancelled()
        transferServer.stop()
        nsdDiscovery.unregisterService()
        securityManager.clearSession()
        TransferForegroundService.stop(appContext)
        _sendState.update {
            it.copy(
                sessionId = "",
                secretCode = "",
                hostIp = "",
                listenPort = 0,
                expiresAtMs = 0L,
                localShareUrl = "",
                qrBitmap = null,
                remainingExpirySec = 0L,
                pendingPeers = emptyList(),
                approvedPeerName = null,
                connectedPeerPlatform = null,
                connectedPeerIp = null,
                progress = TransferProgressState(
                    phase = SessionPhase.CANCELLED,
                    statusMessage = "Transfer cancelled"
                )
            )
        }
    }

    fun resetSendToPicker() {
        cancelActiveSendTransfer()
        _sendState.update { SendUiState(selectedFiles = it.selectedFiles) }
    }

    internal fun handleServerTransferProgress(
        phase: SessionPhase,
        done: Long,
        total: Long,
        speed: Long,
        msg: String
    ) {
        val eta = if (speed > 0L && total > done) (total - done) / speed else null
        val sentFilesSnapshot = if (phase == SessionPhase.COMPLETED) {
            _sendState.value.selectedFiles
        } else {
            emptyList()
        }
        _sendState.update { st ->
            st.copy(
                selectedFiles = if (phase == SessionPhase.COMPLETED) emptyList() else st.selectedFiles,
                progress = st.progress.copy(
                    phase = phase,
                    bytesTransferred = done,
                    totalBytes = total,
                    speedBytesPerSec = speed,
                    etaSeconds = eta,
                    statusMessage = msg
                )
            )
        }

        if (settings.value.notificationsEnabled && phase == SessionPhase.TRANSFERRING) {
            val pct = if (total > 0) ((done * 100) / total).toInt() else 0
            TransferForegroundService.updateProgress(
                appContext,
                "DropLink Sending",
                "$msg · ${LocalFileHelper.formatSpeed(speed)}",
                pct,
                indeterminate = false
            )
        } else if (phase == SessionPhase.COMPLETED) {
            TransferForegroundService.stop(appContext)
            playFeedbackChime()
            val peer = _sendState.value.approvedPeerName ?: "Local Peer"
            viewModelScope.launch(Dispatchers.IO) {
                sentFilesSnapshot.forEach { f ->
                    historyRepo.addRecord(
                        TransferRecord(
                            direction = TransferDirection.SENT,
                            fileName = f.name,
                            mimeType = f.mimeType,
                            fileSizeBytes = f.sizeBytes,
                            localUri = f.uriString,
                            peerName = peer,
                            sha256 = f.sha256,
                            verified = true,
                            status = "Sent",
                            timestampMs = System.currentTimeMillis()
                        )
                    )
                }
            }
        } else if (phase == SessionPhase.CANCELLED || phase == SessionPhase.FAILED) {
            TransferForegroundService.stop(appContext)
        }
    }

    private fun startExpiryCountdown() {
        expiryTimerJob?.cancel()
        expiryTimerJob = viewModelScope.launch {
            while (isActive) {
                val rem = securityManager.remainingExpirySeconds()
                _sendState.update { it.copy(remainingExpirySec = rem) }
                if (rem <= 0L) {
                    val currentPhase = _sendState.value.progress.phase
                    if (currentPhase == SessionPhase.WAITING_FOR_RECEIVER) {
                        transferServer.stop()
                        nsdDiscovery.unregisterService()
                        securityManager.clearSession()
                        _sendState.update {
                            it.copy(
                                progress = it.progress.copy(
                                    phase = SessionPhase.EXPIRED,
                                    statusMessage = "Transfer code expired after 10 minutes"
                                )
                            )
                        }
                    }
                    break
                }
                delay(1000L)
            }
        }
    }

    // --- Receive Flow ---

    fun updateHostInput(host: String) {
        _receiveState.update { it.copy(hostInput = host, errorMessage = null, isClientIsolationHint = false) }
    }

    fun updatePortInput(port: String) {
        _receiveState.update { it.copy(portInput = port.filter { c -> c.isDigit() }.take(5), errorMessage = null) }
    }

    fun updateCodeInput(code: String) {
        _receiveState.update { it.copy(codeInput = code.filter { c -> c.isDigit() }.take(6), errorMessage = null) }
    }

    fun selectDiscoveredDevice(device: DiscoveredDevice) {
        _receiveState.update {
            it.copy(
                hostInput = device.host,
                portInput = device.port.toString(),
                errorMessage = null,
                isClientIsolationHint = false
            )
        }
    }

    fun handleQrScanned(rawPayload: String) {
        val parsed = QrCodeHelper.parseQrPayload(rawPayload)
        if (parsed == null) {
            _receiveState.update {
                it.copy(errorMessage = "QR code is expired or not a valid local Wi-Fi DropLink session.")
            }
            return
        }
        _receiveState.update {
            it.copy(
                hostInput = parsed.host,
                portInput = parsed.port.toString(),
                codeInput = parsed.code,
                errorMessage = null,
                isClientIsolationHint = false
            )
        }
        connectToSender()
    }

    fun connectToSender() {
        val state = _receiveState.value
        val code = state.codeInput.trim()

        if (!networkStatus.value.isWifiConnected) {
            _receiveState.update {
                it.copy(errorMessage = "Not connected to Wi-Fi. Connect to the same Wi-Fi network as the sender.")
            }
            return
        }
        if (code.length != 6) {
            _receiveState.update { it.copy(errorMessage = "Enter the 6-digit transfer code.") }
            return
        }

        var host = state.hostInput.trim()
        var port = state.portInput.toIntOrNull()?.takeIf { it in 1..65535 } ?: 53318

        if (host.isEmpty()) {
            val sendPeers = discoveredDevices.value.filter { it.mode == "send" }
            when {
                sendPeers.size == 1 -> {
                    val dev = sendPeers.first()
                    host = dev.host
                    port = dev.port
                    _receiveState.update { it.copy(hostInput = host, portInput = port.toString()) }
                }
                sendPeers.size > 1 -> {
                    _receiveState.update {
                        it.copy(
                            errorMessage = "Multiple DropLink senders found on Wi-Fi (${sendPeers.size}). Tap one in Nearby on Wi-Fi or scan its QR code."
                        )
                    }
                    return
                }
                else -> {
                    _receiveState.update {
                        it.copy(
                            errorMessage = "No nearby DropLink sender auto-discovered for this code. Scan the sender's QR code or enter their Local IP.",
                            isClientIsolationHint = true
                        )
                    }
                    return
                }
            }
        }

        if (!LocalNetworkMonitor.isPrivateLanIpv4(host)) {
            _receiveState.update {
                it.copy(errorMessage = "Non-local address blocked. DropLink only transfers on the same local Wi-Fi network.")
            }
            return
        }

        receiverPollJob?.cancel()
        viewModelScope.launch {
            _receiveState.update { it.copy(isConnecting = true, errorMessage = null, isClientIsolationHint = false) }
            when (val res = transferClient.authenticate(host, port, code, settings.value.deviceName)) {
                is ClientConnectResult.Authenticated -> {
                    _receiveState.update {
                        it.copy(
                            isConnecting = false,
                            isWaitingApproval = true,
                            senderName = res.senderDeviceName,
                            authToken = res.token,
                            sessionKey = "${host}_${port}_$code"
                        )
                    }
                    pollSenderUntilApproved(host, port, res.token)
                }
                is ClientConnectResult.Error -> {
                    _receiveState.update {
                        it.copy(
                            isConnecting = false,
                            errorMessage = res.message,
                            isClientIsolationHint = res.isClientIsolationHint
                        )
                    }
                }
            }
        }
    }

    private fun pollSenderUntilApproved(host: String, port: Int, token: String) {
        receiverPollJob?.cancel()
        receiverPollJob = viewModelScope.launch {
            while (isActive) {
                val snapRes = transferClient.fetchSession(host, port, token)
                if (snapRes.isFailure) {
                    _receiveState.update {
                        it.copy(
                            isWaitingApproval = false,
                            errorMessage = snapRes.exceptionOrNull()?.message ?: "Lost connection to sender"
                        )
                    }
                    break
                }
                val snap = snapRes.getOrThrow()
                if (snap.status == "rejected" || snap.status == "cancelled" || snap.status == "expired") {
                    _receiveState.update {
                        it.copy(
                            isWaitingApproval = false,
                            errorMessage = "Sender ${snap.status} the transfer request."
                        )
                    }
                    break
                }
                if (snap.approved) {
                    _receiveState.update {
                        it.copy(
                            isWaitingApproval = false,
                            senderName = snap.deviceName,
                            previewFiles = snap.files,
                            progress = TransferProgressState(
                                phase = SessionPhase.APPROVAL_PENDING,
                                totalFiles = snap.files.size,
                                totalBytes = snap.files.sumOf { f -> f.sizeBytes },
                                statusMessage = "Review incoming files before saving"
                            )
                        )
                    }
                    playFeedbackChime()
                    break
                }
                delay(900L)
            }
        }
    }

    fun acceptIncomingFiles() {
        val st = _receiveState.value
        val host = st.hostInput.trim()
        val port = st.portInput.toIntOrNull() ?: 53318
        val token = st.authToken
        val files = st.previewFiles
        if (token.isEmpty() || files.isEmpty()) return

        rxPauseFlag.set(false)
        rxCancelFlag.set(false)
        receiverDownloadJob?.cancel()

        receiverDownloadJob = viewModelScope.launch {
            transferClient.sendAction(host, port, token, "accept")
            val totalBytes = files.sumOf { it.sizeBytes }
            _receiveState.update {
                it.copy(
                    receivedFiles = emptyList(),
                    errorMessage = null,
                    progress = TransferProgressState(
                        phase = SessionPhase.TRANSFERRING,
                        totalFiles = files.size,
                        totalBytes = totalBytes,
                        statusMessage = "Starting local transfer..."
                    )
                )
            }
            if (settings.value.notificationsEnabled) {
                TransferForegroundService.updateProgress(
                    appContext,
                    "DropLink Receiving from ${st.senderName}",
                    "Downloading ${files.size} file(s)...",
                    0,
                    indeterminate = false
                )
            }

            val result = transferClient.downloadFilesWithResume(
                host = host,
                port = port,
                token = token,
                sessionKey = st.sessionKey,
                files = files,
                chunkSizeKb = settings.value.chunkSizeKb,
                pauseFlag = rxPauseFlag,
                cancelFlag = rxCancelFlag,
                onProgress = { idx, fileName, done, total, speed ->
                    val eta = if (speed > 0L && total > done) (total - done) / speed else null
                    val pct = if (total > 0L) ((done * 100L) / total).toInt().coerceIn(0, 100) else 100
                    _receiveState.update { cur ->
                        cur.copy(
                            progress = cur.progress.copy(
                                phase = if (rxPauseFlag.get()) SessionPhase.PAUSED else SessionPhase.TRANSFERRING,
                                currentFileIndex = idx,
                                currentFileName = fileName,
                                bytesTransferred = done,
                                totalBytes = total,
                                speedBytesPerSec = speed,
                                etaSeconds = eta,
                                statusMessage = if (rxPauseFlag.get()) "Paused" else "Downloading $fileName"
                            )
                        )
                    }
                    if (settings.value.notificationsEnabled && !rxPauseFlag.get()) {
                        TransferForegroundService.updateProgress(
                            appContext,
                            "DropLink Receiving",
                            "$fileName · ${LocalFileHelper.formatSpeed(speed)}",
                            pct,
                            indeterminate = false
                        )
                    }
                },
                onFileVerified = { verifiedItem, uri ->
                    viewModelScope.launch {
                        historyRepo.addRecord(
                            TransferRecord(
                                direction = TransferDirection.RECEIVED,
                                fileName = verifiedItem.name,
                                mimeType = verifiedItem.mimeType,
                                fileSizeBytes = verifiedItem.sizeBytes,
                                localUri = uri.toString(),
                                peerName = st.senderName,
                                sha256 = verifiedItem.sha256,
                                verified = true,
                                status = "Verified",
                                timestampMs = System.currentTimeMillis()
                            )
                        )
                    }
                    _receiveState.update { cur ->
                        cur.copy(receivedFiles = cur.receivedFiles + verifiedItem)
                    }
                }
            )

            TransferForegroundService.stop(appContext)
            if (result.isSuccess) {
                playFeedbackChime()
                _receiveState.update { cur ->
                    cur.copy(
                        progress = cur.progress.copy(
                            phase = SessionPhase.COMPLETED,
                            bytesTransferred = totalBytes,
                            totalBytes = totalBytes,
                            statusMessage = "All files verified & saved to Downloads/DropLink"
                        )
                    )
                }
            } else {
                val err = result.exceptionOrNull()?.message ?: "Transfer failed"
                val phase = if (rxCancelFlag.get()) SessionPhase.CANCELLED else SessionPhase.FAILED
                _receiveState.update { cur ->
                    cur.copy(
                        errorMessage = err,
                        progress = cur.progress.copy(
                            phase = phase,
                            errorMessage = err,
                            statusMessage = if (phase == SessionPhase.CANCELLED) "Transfer cancelled" else "Transfer interrupted"
                        )
                    )
                }
            }
        }
    }

    fun rejectIncomingFiles() {
        val st = _receiveState.value
        val host = st.hostInput.trim()
        val port = st.portInput.toIntOrNull() ?: 53318
        viewModelScope.launch {
            if (st.authToken.isNotEmpty()) {
                transferClient.sendAction(host, port, st.authToken, "reject")
            }
            resetReceiveFlow()
        }
    }

    fun toggleReceivePause() {
        val st = _receiveState.value
        val host = st.hostInput.trim()
        val port = st.portInput.toIntOrNull() ?: 53318
        val pausing = !rxPauseFlag.get()
        rxPauseFlag.set(pausing)
        viewModelScope.launch {
            if (st.authToken.isNotEmpty()) {
                transferClient.sendAction(host, port, st.authToken, if (pausing) "pause" else "resume")
            }
        }
        _receiveState.update {
            it.copy(
                progress = it.progress.copy(
                    phase = if (pausing) SessionPhase.PAUSED else SessionPhase.TRANSFERRING,
                    statusMessage = if (pausing) "Paused at verified offset" else "Resuming..."
                )
            )
        }
    }

    fun cancelActiveReceiveTransfer() {
        rxCancelFlag.set(true)
        receiverPollJob?.cancel()
        receiverDownloadJob?.cancel()
        stopReceiveHostSession()
        val st = _receiveState.value
        val host = st.hostInput.trim()
        val port = st.portInput.toIntOrNull() ?: 53318
        viewModelScope.launch {
            if (st.authToken.isNotEmpty()) {
                transferClient.sendAction(host, port, st.authToken, "cancel")
            }
        }
        TransferForegroundService.stop(appContext)
        LocalFileHelper.cleanupAllTempParts(appContext)
        resetReceiveFlow()
    }

    fun resetReceiveFlow() {
        receiverPollJob?.cancel()
        receiverDownloadJob?.cancel()
        stopReceiveHostSession()
        rxPauseFlag.set(false)
        rxCancelFlag.set(false)
        LocalFileHelper.cleanupAllTempParts(appContext)
        _receiveState.update { ReceiveUiState() }
    }

    fun startReceiveHostSession() {
        networkMonitor.refresh()
        val net = networkStatus.value
        val ip = net.localIpAddress
        if (!net.isWifiConnected || ip == null || !LocalNetworkMonitor.isBroadcastableLanIpv4(ip)) {
            _receiveState.update {
                it.copy(errorMessage = "Connect to Wi-Fi or local hotspot before hosting a receive session.")
            }
            return
        }
        // Stop active send server if running so port 53318 is free
        if (_sendState.value.secretCode.isNotEmpty()) {
            cancelActiveSendTransfer()
        }
        val (sid, code) = receiveSecurityManager.createNewSession()
        val currentSettings = settings.value
        val port = receiveHostServer.startReceiveHost(
            bindIp = ip,
            deviceName = currentSettings.deviceName,
            chunkSizeKb = currentSettings.chunkSizeKb
        )
        nsdDiscovery.registerService(currentSettings.deviceName, port, sid, "receive")
        val expiresAtMs = receiveSecurityManager.expiresAtMs
        val url = QrCodeHelper.buildSessionUrl(
            host = ip,
            port = port,
            code = code,
            sessionId = sid,
            mode = "receive",
            expiresAtMs = expiresAtMs
        )
        val qr = QrCodeHelper.generateQrBitmap(url)
        _receiveState.update {
            it.copy(
                errorMessage = null,
                receiveHost = ReceiveHostUiState(
                    active = true,
                    sessionId = sid,
                    secretCode = code,
                    hostIp = ip,
                    listenPort = port,
                    expiresAtMs = expiresAtMs,
                    localUrl = url,
                    qrBitmap = qr,
                    remainingExpirySec = receiveSecurityManager.remainingExpirySeconds()
                )
            )
        }
        receiveHostExpiryJob?.cancel()
        receiveHostExpiryJob = viewModelScope.launch {
            while (isActive) {
                val rem = receiveSecurityManager.remainingExpirySeconds()
                _receiveState.update { st ->
                    st.copy(receiveHost = st.receiveHost.copy(remainingExpirySec = rem))
                }
                if (rem <= 0L) {
                    stopReceiveHostSession()
                    break
                }
                delay(1000L)
            }
        }
    }

    fun approveReceiveHostPeer(peerId: String) {
        val approved = receiveSecurityManager.approvePeer(peerId) ?: return
        _receiveState.update { st ->
            st.copy(
                receiveHost = st.receiveHost.copy(
                    pendingPeers = st.receiveHost.pendingPeers.filterNot { it.peerId == peerId },
                    approvedPeerName = approved.peerName,
                    connectedPeerPlatform = approved.peerPlatform,
                    connectedPeerIp = approved.remoteIp
                ),
                progress = st.progress.copy(
                    phase = SessionPhase.APPROVAL_PENDING,
                    statusMessage = "Connected to ${approved.peerName}. Waiting for file upload..."
                )
            )
        }
    }

    fun denyReceiveHostPeer(peerId: String) {
        receiveSecurityManager.rejectPeer(peerId)
        _receiveState.update { st ->
            st.copy(
                receiveHost = st.receiveHost.copy(
                    pendingPeers = st.receiveHost.pendingPeers.filterNot { it.peerId == peerId }
                )
            )
        }
    }

    fun stopReceiveHostSession() {
        receiveHostExpiryJob?.cancel()
        receiveHostExpiryJob = null
        receiveHostServer.stop()
        receiveSecurityManager.clearSession()
        nsdDiscovery.unregisterService()
        TransferForegroundService.stop(appContext)
        _receiveState.update { st ->
            st.copy(receiveHost = ReceiveHostUiState())
        }
    }

    private fun handleReceiveHostProgress(
        phase: SessionPhase,
        done: Long,
        total: Long,
        speed: Long,
        msg: String
    ) {
        val eta = if (speed > 0L && total > done) (total - done) / speed else null
        _receiveState.update { st ->
            st.copy(
                progress = st.progress.copy(
                    phase = phase,
                    bytesTransferred = done,
                    totalBytes = total,
                    speedBytesPerSec = speed,
                    etaSeconds = eta,
                    statusMessage = msg
                )
            )
        }
        if (settings.value.notificationsEnabled && phase == SessionPhase.TRANSFERRING) {
            val pct = if (total > 0) ((done * 100) / total).toInt() else 0
            TransferForegroundService.updateProgress(
                appContext,
                "DropLink Receiving",
                "$msg · ${LocalFileHelper.formatSpeed(speed)}",
                pct,
                indeterminate = false
            )
        } else if (phase == SessionPhase.COMPLETED) {
            TransferForegroundService.stop(appContext)
            playFeedbackChime()
        } else if (phase == SessionPhase.CANCELLED || phase == SessionPhase.FAILED) {
            TransferForegroundService.stop(appContext)
        }
    }

    // --- Settings & History ---

    fun updateDeviceName(name: String) {
        viewModelScope.launch { settingsRepo.updateDeviceName(name) }
    }

    fun updateThemePreference(pref: ThemePreference) {
        viewModelScope.launch { settingsRepo.updateThemePreference(pref) }
    }

    fun deleteHistoryRecord(id: Long) {
        viewModelScope.launch { historyRepo.deleteRecord(id) }
    }

    fun clearAllHistory() {
        viewModelScope.launch { historyRepo.clearAll() }
    }

    private fun playFeedbackChime() {
        if (!settings.value.soundFeedbackEnabled) return
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val tone = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 70)
                tone.startTone(ToneGenerator.TONE_PROP_ACK, 160)
                delay(220)
                tone.release()
            }
        }
    }

    override fun onCleared() {
        expiryTimerJob?.cancel()
        receiveHostExpiryJob?.cancel()
        receiverPollJob?.cancel()
        receiverDownloadJob?.cancel()
        transferServer.stop()
        receiveHostServer.stop()
        nsdDiscovery.unregisterService()
        nsdDiscovery.stopDiscovery()
        networkMonitor.stopMonitoring()
        TransferForegroundService.stop(appContext)
        LocalFileHelper.cleanupAllTempParts(appContext)
        super.onCleared()
    }
}
