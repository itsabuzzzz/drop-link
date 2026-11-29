package com.example.ui

import android.widget.Toast
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.ArrowDownward
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.data.LocalFileHelper
import com.example.model.TransferDirection
import com.example.model.TransferRecord
import com.example.ui.theme.LocalLiquidGlassColors
import java.text.DateFormat
import java.util.Date

@Composable
fun HistoryScreen(
    records: List<TransferRecord>,
    onDeleteRecord: (Long) -> Unit,
    onClearAll: () -> Unit,
    onBack: () -> Unit
) {
    val glass = LocalLiquidGlassColors.current
    val context = LocalContext.current
    var filterIndex by remember { mutableStateOf(0) } // 0=All, 1=Sent, 2=Received
    var showClearDialog by remember { mutableStateOf(false) }

    val availableBytes = remember { LocalFileHelper.getAvailableStorageBytes(context) }
    val filtered = remember(records, filterIndex) {
        when (filterIndex) {
            1 -> records.filter { it.direction == TransferDirection.SENT }
            2 -> records.filter { it.direction == TransferDirection.RECEIVED }
            else -> records
        }
    }

    if (showClearDialog) {
        AlertDialog(
            onDismissRequest = { showClearDialog = false },
            title = { Text("Clear Transfer History") },
            text = { Text("Remove all transfer log entries? Saved files in Downloads/DropLink are not deleted.") },
            confirmButton = {
                TextButton(onClick = {
                    showClearDialog = false
                    onClearAll()
                }) {
                    Text("Clear All", color = glass.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { showClearDialog = false }) { Text("Cancel") }
            }
        )
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .systemBarsPadding(),
        contentAlignment = Alignment.TopCenter
    ) {
        Column(
            modifier = Modifier
                .widthIn(max = 580.dp)
                .fillMaxSize()
                .padding(horizontal = 20.dp, vertical = 14.dp)
        ) {
            // Header
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(
                        onClick = onBack,
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(glass.glassSurface)
                            .border(1.dp, glass.glassBorderTop, CircleShape)
                            .testTag("history_back_button")
                    ) {
                        Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "Back", tint = glass.textPrimary)
                    }
                    Spacer(modifier = Modifier.width(12.dp))
                    Text("Transfer History", style = MaterialTheme.typography.headlineSmall, color = glass.textPrimary)
                }
                if (records.isNotEmpty()) {
                    IconButton(
                        onClick = { showClearDialog = true },
                        modifier = Modifier
                            .size(48.dp)
                            .clip(CircleShape)
                            .background(glass.errorSoft)
                            .testTag("clear_history_button")
                    ) {
                        Icon(Icons.Rounded.DeleteSweep, contentDescription = "Clear history", tint = glass.error)
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            // Storage status pill
            LiquidGlassCard(contentPadding = 14.dp) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Rounded.Storage, contentDescription = null, tint = glass.accent, modifier = Modifier.size(18.dp))
                        Text("Device Free Storage", style = MaterialTheme.typography.labelLarge, color = glass.textPrimary)
                    }
                    Text(
                        text = LocalFileHelper.formatBytes(availableBytes),
                        style = MaterialTheme.typography.labelLarge,
                        color = glass.accent
                    )
                }
            }

            Spacer(modifier = Modifier.height(12.dp))

            // Filter Pills
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(18.dp))
                    .background(glass.glassSurface)
                    .border(1.dp, glass.glassBorderBottom, RoundedCornerShape(18.dp))
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                listOf("All", "Sent", "Received").forEachIndexed { idx, label ->
                    val active = filterIndex == idx
                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .height(40.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (active) glass.accent else Color.Transparent)
                            .clickable { filterIndex = idx },
                        contentAlignment = Alignment.Center
                    ) {
                        Text(
                            text = label,
                            style = MaterialTheme.typography.labelLarge,
                            color = if (active) Color.White else glass.textSecondary
                        )
                    }
                }
            }

            Spacer(modifier = Modifier.height(14.dp))

            if (filtered.isEmpty()) {
                LiquidGlassCard(modifier = Modifier.fillMaxWidth()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 28.dp),
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.History,
                            contentDescription = null,
                            tint = glass.textSecondary.copy(alpha = 0.5f),
                            modifier = Modifier.size(44.dp)
                        )
                        Spacer(modifier = Modifier.height(10.dp))
                        Text("No Transfers Yet", style = MaterialTheme.typography.titleMedium, color = glass.textPrimary)
                        Spacer(modifier = Modifier.height(4.dp))
                        Text(
                            text = "Completed local Wi-Fi sends and receives will appear here.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = glass.textSecondary
                        )
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    items(filtered, key = { it.id }) { rec ->
                        val dateStr = remember(rec.timestampMs) {
                            DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT)
                                .format(Date(rec.timestampMs))
                        }
                        LiquidGlassCard(contentPadding = 14.dp) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(40.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(
                                            if (rec.direction == TransferDirection.SENT) glass.accentSoft else glass.successSoft
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = if (rec.direction == TransferDirection.SENT) {
                                            Icons.Rounded.ArrowUpward
                                        } else {
                                            Icons.Rounded.ArrowDownward
                                        },
                                        contentDescription = rec.direction.name,
                                        tint = if (rec.direction == TransferDirection.SENT) glass.accent else glass.success,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(12.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = rec.fileName,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = glass.textPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = "${LocalFileHelper.formatBytes(rec.fileSizeBytes)} · ${rec.peerName} · $dateStr",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = glass.textSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    if (rec.sha256.isNotEmpty()) {
                                        Text(
                                            text = "SHA-256: ${rec.sha256.take(12)}…",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = if (rec.verified) glass.success else glass.textSecondary
                                        )
                                    }
                                }
                            }
                            Spacer(modifier = Modifier.height(8.dp))
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.End
                            ) {
                                if (rec.direction == TransferDirection.RECEIVED && rec.localUri.isNotEmpty()) {
                                    TextButton(onClick = {
                                        val ok = LocalFileHelper.openFile(context, rec.localUri, rec.mimeType)
                                        if (!ok) Toast.makeText(context, "No viewer app found for this file", Toast.LENGTH_SHORT).show()
                                    }) {
                                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text("Open")
                                    }
                                    TextButton(onClick = {
                                        LocalFileHelper.shareFile(context, rec.localUri, rec.mimeType, rec.fileName)
                                    }) {
                                        Icon(Icons.Rounded.Share, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(4.dp))
                                        Text("Share")
                                    }
                                }
                                IconButton(
                                    onClick = { onDeleteRecord(rec.id) },
                                    modifier = Modifier.size(48.dp)
                                ) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "Delete entry", tint = glass.error)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
