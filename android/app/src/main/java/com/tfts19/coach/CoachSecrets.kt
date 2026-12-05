package com.tfts19.coach

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class CoachSecrets(private val context: Context) {
    private val alias = "com.tfts19.coach.ai"
    private fun file(field: String) = AtomicFile(File(context.noBackupFilesDir, field))

    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun key(): SecretKey {
        (keyStore().getKey(alias, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance("AES", "AndroidKeyStore").run { init(spec); generateKey() }
    }

    fun contains(field: String) = file(field).baseFile.isFile

    // An empty value means no credential was saved. Null means the saved value cannot be opened.
    fun read(field: String): String? {
        if (!contains(field)) return ""
        return try {
            val data = file(field).readFully()
            val savedKey = keyStore().getKey(alias, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, savedKey, GCMParameterSpec(128, data, 0, 12))
            cipher.updateAAD(field.toByteArray())
            cipher.doFinal(data, 12, data.size - 12).toString(Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun write(field: String, value: String) {
        val target = file(field)
        if (value.isBlank()) {
            target.delete()
            return
        }
        val cipher = try {
            encryptionCipher()
        } catch (_: KeyPermanentlyInvalidatedException) {
            keyStore().deleteEntry(alias)
            encryptionCipher()
        }
        cipher.updateAAD(field.toByteArray())
        val bytes = cipher.iv + cipher.doFinal(value.toByteArray())
        val stream = target.startWrite()
        try {
            stream.write(bytes)
            target.finishWrite(stream)
        } catch (e: Exception) {
            target.failWrite(stream)
            throw e
        }
    }

    private fun encryptionCipher() = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(Cipher.ENCRYPT_MODE, key())
    }
}
