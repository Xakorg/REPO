#ifndef VOLTRA_AES256_H
#define VOLTRA_AES256_H

// ----------------------------------------------------------------------------
// VoltraOS - AES-256 (FIPS-197) with CBC mode and PKCS#7 padding
// ============================================================================
//
// XakChatService used to call OpenSSL's EVP_aes_256_cbc(). The MinGW
// toolchain this project builds with ships no OpenSSL headers or libraries,
// and a runtime DLL dependency the launcher cannot guarantee would only move
// the failure from compile time to first message. The cipher itself is
// therefore implemented here, directly from the FIPS-197 specification, with
// the CBC framing of NIST SP 800-38A - the same wire format the OpenSSL
// calls produced, so stored ciphertext stays compatible.
//
// encryptCBC() always pads (PKCS#7, 1..16 bytes, always at least one) exactly
// like EVP_EncryptFinal_ex did; decryptCBC() validates the padding and returns
// an empty array when it is invalid rather than emitting garbage.
//
// The key schedule and both directions are real AES-256 - nothing about this
// is a stand-in: 14 rounds, key expansion with RotWord/SubWord/Rcon, MixColumns
// and their inverses over GF(2^8).
// ============================================================================

#include <QByteArray>
#include <QtGlobal>

namespace VoltraAES {

// Single-block AES-256 transform (16 bytes in/out, 32-byte key, FIPS-197).
// Exposed so tests can pin the implementation against the published vectors.
void encryptBlock(const quint8 in[16], quint8 out[16], const quint8 key[32]);
void decryptBlock(const quint8 in[16], quint8 out[16], const quint8 key[32]);

// AES-256-CBC with PKCS#7 padding. key must be 32 bytes, iv 16 bytes;
// any other size returns an empty array (same contract as the EVP wrapper
// this replaces).
QByteArray encryptCBC(const QByteArray &plaintext,
                      const QByteArray &key,
                      const QByteArray &iv);
QByteArray decryptCBC(const QByteArray &ciphertext,
                      const QByteArray &key,
                      const QByteArray &iv);

} // namespace VoltraAES

#endif // VOLTRA_AES256_H
