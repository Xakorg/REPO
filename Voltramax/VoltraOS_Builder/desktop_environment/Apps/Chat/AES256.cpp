#include "AES256.h"

#include <cstring>

namespace {

// ----------------------------------------------------------------------------
// GF(2^8) arithmetic - the field the AES specification is defined over.
// ----------------------------------------------------------------------------
inline quint8 xtime(quint8 x)
{
    return quint8((quint8(x << 1)) ^ ((x & 0x80) ? 0x1B : 0x00));
}

inline quint8 gmul(quint8 a, quint8 b)
{
    quint8 p = 0;
    for (int i = 0; i < 8; ++i) {
        if (b & 1)
            p = quint8(p ^ a);
        a = xtime(a);
        b = quint8(b >> 1);
    }
    return p;
}

inline quint8 rotl8(quint8 x, int n)
{
    return quint8((x << n) | (x >> (8 - n)));
}

// ----------------------------------------------------------------------------
// S-box / inverse S-box, generated from the definition (multiplicative
// inverse in GF(2^8) followed by the affine transform) rather than pasted as
// 256 opaque bytes - a transcription slip in a pasted table is invisible,
// a wrong inverse is caught the moment a known test vector runs.
// ----------------------------------------------------------------------------
struct AesTables {
    quint8 sbox[256];
    quint8 invSbox[256];

    AesTables()
    {
        for (int i = 0; i < 256; ++i) {
            quint8 inv = 0;
            if (i != 0) {
                // x^254 == x^-1 in GF(2^8) for every non-zero x.
                quint8 base = quint8(i);
                quint8 result = 1;
                int exp = 254;
                while (exp > 0) {
                    if (exp & 1)
                        result = gmul(result, base);
                    base = gmul(base, base);
                    exp >>= 1;
                }
                inv = result;
            }
            // Affine transform: b ^ rotl(b,1) ^ rotl(b,2) ^ rotl(b,3) ^ rotl(b,4) ^ 0x63
            const quint8 s = quint8(inv ^ rotl8(inv, 1) ^ rotl8(inv, 2)
                                    ^ rotl8(inv, 3) ^ rotl8(inv, 4) ^ 0x63);
            sbox[i] = s;
            invSbox[s] = quint8(i);
        }
    }
};

const AesTables &tables()
{
    static const AesTables t;
    return t;
}

// ----------------------------------------------------------------------------
// Key schedule - FIPS-197 section 5.2 for Nk=8, Nr=14 (AES-256).
// 4 * (Nr + 1) = 60 words = 240 bytes of round keys.
// ----------------------------------------------------------------------------
constexpr int kNumWords = 60;   // 4 * (14 + 1)
constexpr int kNumRounds = 14;

struct KeySchedule {
    quint8 words[kNumWords][4];
};

void expandKey(const quint8 key[32], KeySchedule &ks)
{
    std::memcpy(ks.words, key, 32);

    quint8 rcon = 0x01;
    for (int i = 8; i < kNumWords; ++i) {
        quint8 temp[4] = { ks.words[i - 1][0], ks.words[i - 1][1],
                           ks.words[i - 1][2], ks.words[i - 1][3] };

        if (i % 8 == 0) {
            // RotWord + SubWord + Rcon
            const quint8 t = temp[0];
            temp[0] = temp[1];
            temp[1] = temp[2];
            temp[2] = temp[3];
            temp[3] = t;
            for (int k = 0; k < 4; ++k)
                temp[k] = tables().sbox[temp[k]];
            temp[0] = quint8(temp[0] ^ rcon);
            rcon = xtime(rcon);
        } else if (i % 8 == 4) {
            // SubWord only
            for (int k = 0; k < 4; ++k)
                temp[k] = tables().sbox[temp[k]];
        }

        for (int k = 0; k < 4; ++k)
            ks.words[i][k] = quint8(ks.words[i - 8][k] ^ temp[k]);
    }
}

// ----------------------------------------------------------------------------
// Round primitives. State layout follows FIPS-197: in[r + 4c] is row r,
// column c, which makes each round-key word (column c) align with bytes
// 4c..4c+3 of the state.
// ----------------------------------------------------------------------------
// The round key is the full 16-byte block (4 words, contiguous): state byte
// j (== row j%4, column j/4 per FIPS-197) XORs flat round-key byte j.
inline void addRoundKey(quint8 s[16], const quint8 *rk)
{
    for (int j = 0; j < 16; ++j)
        s[j] = quint8(s[j] ^ rk[j]);
}

inline void subBytes(quint8 s[16])
{
    for (int i = 0; i < 16; ++i)
        s[i] = tables().sbox[s[i]];
}

inline void invSubBytes(quint8 s[16])
{
    for (int i = 0; i < 16; ++i)
        s[i] = tables().invSbox[s[i]];
}

void shiftRows(quint8 s[16])
{
    quint8 t;
    // Row 1: rotate left by 1
    t = s[1];  s[1] = s[5];  s[5] = s[9];  s[9] = s[13];  s[13] = t;
    // Row 2: rotate left by 2
    t = s[2];  s[2] = s[10]; s[10] = t;
    t = s[6];  s[6] = s[14]; s[14] = t;
    // Row 3: rotate left by 3 (== rotate right by 1)
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;
}

void invShiftRows(quint8 s[16])
{
    quint8 t;
    // Row 1: rotate right by 1
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    // Row 2: rotate left by 2 (its own inverse)
    t = s[2];  s[2] = s[10]; s[10] = t;
    t = s[6];  s[6] = s[14]; s[14] = t;
    // Row 3: rotate left by 1
    t = s[3];  s[3] = s[7];  s[7] = s[11]; s[11] = s[15]; s[15] = t;
}

void mixColumns(quint8 s[16])
{
    for (int c = 0; c < 4; ++c) {
        quint8 *a = s + 4 * c;
        const quint8 a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3];
        a[0] = quint8(gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3);
        a[1] = quint8(a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3);
        a[2] = quint8(a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3));
        a[3] = quint8(gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2));
    }
}

void invMixColumns(quint8 s[16])
{
    for (int c = 0; c < 4; ++c) {
        quint8 *a = s + 4 * c;
        const quint8 a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3];
        a[0] = quint8(gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9));
        a[1] = quint8(gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13));
        a[2] = quint8(gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11));
        a[3] = quint8(gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14));
    }
}

// ----------------------------------------------------------------------------
// Cipher / inverse cipher - FIPS-197 section 5.1 and 5.3 (Nr = 14).
// ----------------------------------------------------------------------------
void cipherBlock(const quint8 in[16], quint8 out[16], const KeySchedule &ks)
{
    quint8 s[16];
    std::memcpy(s, in, 16);

    addRoundKey(s, ks.words[0]);
    for (int round = 1; round < kNumRounds; ++round) {
        subBytes(s);
        shiftRows(s);
        mixColumns(s);
        addRoundKey(s, ks.words[4 * round]);
    }
    subBytes(s);
    shiftRows(s);
    addRoundKey(s, ks.words[4 * kNumRounds]);

    std::memcpy(out, s, 16);
}

void invCipherBlock(const quint8 in[16], quint8 out[16], const KeySchedule &ks)
{
    quint8 s[16];
    std::memcpy(s, in, 16);

    addRoundKey(s, ks.words[4 * kNumRounds]);
    for (int round = kNumRounds - 1; round >= 1; --round) {
        invShiftRows(s);
        invSubBytes(s);
        addRoundKey(s, ks.words[4 * round]);
        invMixColumns(s);
    }
    invShiftRows(s);
    invSubBytes(s);
    addRoundKey(s, ks.words[0]);

    std::memcpy(out, s, 16);
}

} // namespace

namespace VoltraAES {

void encryptBlock(const quint8 in[16], quint8 out[16], const quint8 key[32])
{
    KeySchedule ks;
    expandKey(key, ks);
    cipherBlock(in, out, ks);
}

void decryptBlock(const quint8 in[16], quint8 out[16], const quint8 key[32])
{
    KeySchedule ks;
    expandKey(key, ks);
    invCipherBlock(in, out, ks);
}

QByteArray encryptCBC(const QByteArray &plaintext,
                      const QByteArray &key,
                      const QByteArray &iv)
{
    if (key.size() != 32 || iv.size() != 16)
        return QByteArray();

    // PKCS#7: pad to the next block boundary; a full block when already aligned.
    const int pad = 16 - int(plaintext.size() % 16);
    QByteArray buf = plaintext;
    buf.append(QByteArray(pad, char(pad)));

    KeySchedule ks;
    expandKey(reinterpret_cast<const quint8 *>(key.constData()), ks);

    QByteArray out(buf.size(), Qt::Uninitialized);
    const quint8 *src = reinterpret_cast<const quint8 *>(buf.constData());
    quint8 *dst = reinterpret_cast<quint8 *>(out.data());

    quint8 prev[16];
    std::memcpy(prev, iv.constData(), 16);

    for (qsizetype off = 0; off < buf.size(); off += 16) {
        quint8 block[16];
        for (int i = 0; i < 16; ++i)
            block[i] = quint8(src[off + i] ^ prev[i]);
        cipherBlock(block, dst + off, ks);
        std::memcpy(prev, dst + off, 16);
    }
    return out;
}

QByteArray decryptCBC(const QByteArray &ciphertext,
                      const QByteArray &key,
                      const QByteArray &iv)
{
    if (key.size() != 32 || iv.size() != 16)
        return QByteArray();
    if (ciphertext.isEmpty() || (ciphertext.size() % 16) != 0)
        return QByteArray();

    KeySchedule ks;
    expandKey(reinterpret_cast<const quint8 *>(key.constData()), ks);

    QByteArray out(ciphertext.size(), Qt::Uninitialized);
    const quint8 *src = reinterpret_cast<const quint8 *>(ciphertext.constData());
    quint8 *dst = reinterpret_cast<quint8 *>(out.data());

    quint8 prev[16];
    std::memcpy(prev, iv.constData(), 16);

    for (qsizetype off = 0; off < ciphertext.size(); off += 16) {
        quint8 plain[16];
        invCipherBlock(src + off, plain, ks);
        for (int i = 0; i < 16; ++i)
            dst[off + i] = quint8(plain[i] ^ prev[i]);
        std::memcpy(prev, src + off, 16);
    }

    // PKCS#7 unpad with full validation - invalid padding means the wrong
    // key or corrupted ciphertext, never data to hand back.
    const quint8 padValue = dst[ciphertext.size() - 1];
    if (padValue < 1 || padValue > 16)
        return QByteArray();
    for (qsizetype i = ciphertext.size() - padValue; i < ciphertext.size(); ++i) {
        if (dst[i] != padValue)
            return QByteArray();
    }
    out.chop(padValue);
    return out;
}

} // namespace VoltraAES
