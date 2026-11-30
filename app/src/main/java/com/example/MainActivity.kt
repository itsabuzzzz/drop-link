package com.example

import android.graphics.Color as AndroidColor
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.example.ui.HistoryScreen
import com.example.ui.HomeScreen
import com.example.ui.LiquidGlassBackground
import com.example.ui.ReceiveScreen
import com.example.ui.SendScreen
import com.example.ui.SettingsScreen
import com.example.ui.theme.DropLinkTheme
import com.example.ui.theme.resolveDarkTheme
import com.example.viewmodel.DropLinkViewModel

object DropLinkRoutes {
    const val HOME = "home"
    const val SEND = "send"
    const val RECEIVE = "receive"
    const val HISTORY = "history"
    const val SETTINGS = "settings"
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val vm: DropLinkViewModel = viewModel()
            val settings by vm.settings.collectAsStateWithLifecycle()
            val networkStatus by vm.networkStatus.collectAsStateWithLifecycle()
            val discoveredDevices by vm.discoveredDevices.collectAsStateWithLifecycle()
            val discoveryStatus by vm.discoveryStatus.collectAsStateWithLifecycle()
            val sendState by vm.sendState.collectAsStateWithLifecycle()
            val receiveState by vm.receiveState.collectAsStateWithLifecycle()
            val historyRecords by vm.historyRecords.collectAsStateWithLifecycle()
            val isDark = resolveDarkTheme(
                themePreference = settings.themePreference,
                systemInDarkTheme = isSystemInDarkTheme()
            )

            DisposableEffect(isDark) {
                enableEdgeToEdge(
                    statusBarStyle = if (isDark) {
                        SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                    } else {
                        SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                    },
                    navigationBarStyle = if (isDark) {
                        SystemBarStyle.dark(AndroidColor.TRANSPARENT)
                    } else {
                        SystemBarStyle.light(AndroidColor.TRANSPARENT, AndroidColor.TRANSPARENT)
                    }
                )
                onDispose {}
            }

            DropLinkTheme(themePreference = settings.themePreference) {
                LiquidGlassBackground {
                    val navController = rememberNavController()
                    NavHost(
                        navController = navController,
                        startDestination = DropLinkRoutes.HOME,
                        enterTransition = { fadeIn(animationSpec = tween(180)) },
                        exitTransition = { fadeOut(animationSpec = tween(180)) }
                    ) {
                        composable(DropLinkRoutes.HOME) {
                            HomeScreen(
                                networkStatus = networkStatus,
                                discoveredDevices = discoveredDevices,
                                discoveryStatus = discoveryStatus,
                                activeSendPhase = sendState.progress.phase,
                                activeReceivePhase = receiveState.progress.phase,
                                onRefreshNetwork = { vm.refreshNetwork() },
                                onNavigateSend = { navController.navigate(DropLinkRoutes.SEND) },
                                onNavigateReceive = { navController.navigate(DropLinkRoutes.RECEIVE) },
                                onNavigateHistory = { navController.navigate(DropLinkRoutes.HISTORY) },
                                onNavigateSettings = { navController.navigate(DropLinkRoutes.SETTINGS) }
                            )
                        }

                        composable(DropLinkRoutes.SEND) {
                            SendScreen(
                                uiState = sendState,
                                networkStatus = networkStatus,
                                notificationsEnabled = settings.notificationsEnabled,
                                hapticEnabled = settings.hapticFeedbackEnabled,
                                onAddFiles = vm::addSelectedFiles,
                                onRemoveFile = vm::removeSelectedFile,
                                onClearFiles = vm::clearSelectedFiles,
                                onCreateTransfer = vm::createSendSession,
                                onApprovePeer = vm::approvePeer,
                                onDenyPeer = vm::denyPeer,
                                onTogglePause = vm::toggleSendPause,
                                onCancelTransfer = vm::cancelActiveSendTransfer,
                                onResetToPicker = vm::resetSendToPicker,
                                onBack = { navController.popBackStack() }
                            )
                        }

                        composable(DropLinkRoutes.RECEIVE) {
                            ReceiveScreen(
                                uiState = receiveState,
                                networkStatus = networkStatus,
                                discoveredDevices = discoveredDevices,
                                discoveryStatus = discoveryStatus,
                                onRefreshDiscovery = vm::refreshNetwork,
                                onSelectDevice = vm::selectDiscoveredDevice,
                                onHostChange = vm::updateHostInput,
                                onPortChange = vm::updatePortInput,
                                onCodeChange = vm::updateCodeInput,
                                onQrScanned = vm::handleQrScanned,
                                onConnect = vm::connectToSender,
                                onAcceptFiles = vm::acceptIncomingFiles,
                                onRejectFiles = vm::rejectIncomingFiles,
                                onTogglePause = vm::toggleReceivePause,
                                onCancel = vm::cancelActiveReceiveTransfer,
                                onReset = vm::resetReceiveFlow,
                                onStartReceiveHost = vm::startReceiveHostSession,
                                onStopReceiveHost = vm::stopReceiveHostSession,
                                onApproveUploadPeer = vm::approveReceiveHostPeer,
                                onDenyUploadPeer = vm::denyReceiveHostPeer,
                                onBack = { navController.popBackStack() }
                            )
                        }

                        composable(DropLinkRoutes.HISTORY) {
                            HistoryScreen(
                                records = historyRecords,
                                onDeleteRecord = vm::deleteHistoryRecord,
                                onClearAll = vm::clearAllHistory,
                                onBack = { navController.popBackStack() }
                            )
                        }

                        composable(DropLinkRoutes.SETTINGS) {
                            SettingsScreen(
                                settings = settings,
                                networkStatus = networkStatus,
                                onUpdateDeviceName = vm::updateDeviceName,
                                onUpdateTheme = vm::updateThemePreference,
                                onOpenHistory = { navController.navigate(DropLinkRoutes.HISTORY) },
                                onBack = { navController.popBackStack() }
                            )
                        }
                    }
                }
            }
        }
    }
}
