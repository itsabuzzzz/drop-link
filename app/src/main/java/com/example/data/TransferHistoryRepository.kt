package com.example.data

import com.example.model.TransferRecord
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

class TransferHistoryRepository(private val dao: TransferHistoryDao) {
    val historyRecords: Flow<List<TransferRecord>> =
        dao.getAllRecords().map { entities -> entities.map { it.toDomain() } }

    suspend fun addRecord(record: TransferRecord): Long {
        return dao.insertRecord(record.toEntity())
    }

    suspend fun deleteRecord(id: Long) {
        dao.deleteById(id)
    }

    suspend fun clearAll() {
        dao.clearAll()
    }
}
