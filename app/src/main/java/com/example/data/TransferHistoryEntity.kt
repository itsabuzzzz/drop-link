package com.example.data

import androidx.room.Entity
import androidx.room.PrimaryKey
import com.example.model.TransferDirection
import com.example.model.TransferRecord

@Entity(tableName = "transfer_history")
data class TransferHistoryEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0L,
    val direction: String,
    val fileName: String,
    val mimeType: String,
    val fileSizeBytes: Long,
    val localUri: String,
    val peerName: String,
    val sha256: String,
    val verified: Boolean,
    val status: String,
    val timestampMs: Long
) {
    fun toDomain(): TransferRecord = TransferRecord(
        id = id,
        direction = if (direction == TransferDirection.SENT.name) TransferDirection.SENT else TransferDirection.RECEIVED,
        fileName = fileName,
        mimeType = mimeType,
        fileSizeBytes = fileSizeBytes,
        localUri = localUri,
        peerName = peerName,
        sha256 = sha256,
        verified = verified,
        status = status,
        timestampMs = timestampMs
    )
}

fun TransferRecord.toEntity(): TransferHistoryEntity = TransferHistoryEntity(
    id = id,
    direction = direction.name,
    fileName = fileName,
    mimeType = mimeType,
    fileSizeBytes = fileSizeBytes,
    localUri = localUri,
    peerName = peerName,
    sha256 = sha256,
    verified = verified,
    status = status,
    timestampMs = timestampMs
)
