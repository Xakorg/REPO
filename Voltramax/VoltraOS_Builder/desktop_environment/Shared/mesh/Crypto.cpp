// ============================================================================
// Shared/mesh/Crypto.cpp
// ----------------------------------------------------------------------------
// See Crypto.h for the algorithm choices and the credit-signing threat model.
//
// This file is split into four sections:
//   1. Hand-rolled, portable primitives: SHA-256, HMAC, HKDF, ChaCha20,
//      Poly1305, AEAD, constant-time compare, replay window.
//   2. Windows CNG (BCrypt) integration: P-256 keygen, ECDH, ECDSA, AES-GCM.
//      Conditionally compiled; every entry point degrades to a reportable
//      "unavailable" rather than to a silent no-op.
//   3. Nonce / id / fingerprint helpers.
//   4. Backend capability probe.
//
// Every hand-rolled primitive in section 1 is verified against a published test
// vector by Shared/mesh/tests/mesh_selftest.cpp on this machine.
// ============================================================================
#include "Crypto.h"

#include <algorithm>
#include <cstring>

#if defined(_WIN32)
// BCRYPT_KDF_RAW_SECRET and several other symbols are gated on NTDDI_VERSION
// in the SDK headers, which defaults to a value that excludes them. VoltraOS
// targets Windows 10 or later, so the target macro is set here before windows.h
// is pulled in. Setting it in a translation unit that needs it, rather than on
// the compiler command line, keeps the mesh core independent of build-system
// defaults that another platform's headers may not understand.
#  ifndef _WIN32_WINNT
#    define _WIN32_WINNT 0x0A00 // Windows 10
#  endif
#  ifndef WINVER
#    define WINVER 0x0A00
#  endif
#  ifndef NTDDI_VERSION
#    define NTDDI_VERSION 0x0A000000 // NTDDI_WIN10
#  endif
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <windows.h>
#  include <bcrypt.h>
#  include <ntstatus.h>
#endif

namespace xk {

namespace {

// ===========================================================================
// 1. HAND-ROLLED PORTABLE PRIMITIVES
// ===========================================================================

inline u32 rotr32(u32 value, u32 shift)
{
    return (value >> shift) | (value << (32 - shift));
}

inline u32 rotl32(u32 value, u32 shift)
{
    return (value << shift) | (value >> (32 - shift));
}

inline u32 getU32LE(const u8 *p)
{
    return static_cast<u32>(p[0]) | (static_cast<u32>(p[1]) << 8) |
           (static_cast<u32>(p[2]) << 16) | (static_cast<u32>(p[3]) << 24);
}

inline void putU32LE(u8 *p, u32 v)
{
    p[0] = static_cast<u8>(v & 0xFF);
    p[1] = static_cast<u8>((v >> 8) & 0xFF);
    p[2] = static_cast<u8>((v >> 16) & 0xFF);
    p[3] = static_cast<u8>((v >> 24) & 0xFF);
}

inline u64 getU64LE(const u8 *p)
{
    u64 v = 0;
    for (int i = 7; i >= 0; --i) {
        v = (v << 8) | static_cast<u64>(p[i]);
    }
    return v;
}

inline void putU64LE(u8 *p, u64 v)
{
    for (int i = 0; i < 8; ++i) {
        p[i] = static_cast<u8>((v >> (8 * i)) & 0xFF);
    }
}

// FIPS 180-4 section 4.2.2 constants.
const u32 kSha256K[64] = {
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
};

const u32 kSha256H0[8] = {
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
};

} // namespace

// ---------------------------------------------------------------------------
// SHA-256
// ---------------------------------------------------------------------------

Sha256::Sha256()
{
    reset();
}

void Sha256::reset()
{
    for (int i = 0; i < 8; ++i) {
        m_state[i] = kSha256H0[i];
    }
    m_bitLength = 0;
    m_bufferLength = 0;
    std::memset(m_buffer, 0, sizeof(m_buffer));
}

void Sha256::processBlock(const u8 *block)
{
    u32 w[64];
    for (int i = 0; i < 16; ++i) {
        w[i] = getU32BE(block + 4 * i);
    }
    for (int i = 16; i < 64; ++i) {
        const u32 s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        const u32 s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }

    u32 a = m_state[0];
    u32 b = m_state[1];
    u32 c = m_state[2];
    u32 d = m_state[3];
    u32 e = m_state[4];
    u32 f = m_state[5];
    u32 g = m_state[6];
    u32 h = m_state[7];

    for (int i = 0; i < 64; ++i) {
        const u32 bigS1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        const u32 ch = (e & f) ^ ((~e) & g);
        const u32 temp1 = h + bigS1 + ch + kSha256K[i] + w[i];
        const u32 bigS0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        const u32 maj = (a & b) ^ (a & c) ^ (b & c);
        const u32 temp2 = bigS0 + maj;

        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = b;
        b = a;
        a = temp1 + temp2;
    }

    m_state[0] += a;
    m_state[1] += b;
    m_state[2] += c;
    m_state[3] += d;
    m_state[4] += e;
    m_state[5] += f;
    m_state[6] += g;
    m_state[7] += h;
}

void Sha256::update(const void *data, std::size_t length)
{
    if (data == nullptr || length == 0) {
        return;
    }
    const u8 *bytes = static_cast<const u8 *>(data);
    m_bitLength += static_cast<u64>(length) * 8ull;

    while (length > 0) {
        const std::size_t room = 64 - m_bufferLength;
        const std::size_t take = (std::min)(length, room);
        std::memcpy(m_buffer + m_bufferLength, bytes, take);
        m_bufferLength += take;
        bytes += take;
        length -= take;
        if (m_bufferLength == 64) {
            processBlock(m_buffer);
            m_bufferLength = 0;
        }
    }
}

Sha256Digest Sha256::finalize()
{
    // Padding: 0x80, then zeros until the length field leaves 8 bytes in the
    // current block, then the 64-bit big-endian bit length.
    const u64 totalBits = m_bitLength;
    u8 pad = 0x80;
    update(&pad, 1);
    // update() above has already added 8 bits to m_bitLength, so restore it:
    // the length field must describe only the original message, not the padding
    // that follows it.
    m_bitLength = totalBits;

    // Padding bytes are written directly rather than through update(), because
    // update() advances m_bitLength and padding is not part of the message.
    while (m_bufferLength != 56) {
        // Bypass update()'s length accounting for padding bytes.
        m_buffer[m_bufferLength++] = 0x00;
        if (m_bufferLength == 64) {
            processBlock(m_buffer);
            m_bufferLength = 0;
        }
    }

    u8 lengthBytes[8];
    putU64BE(lengthBytes, m_bitLength);
    std::memcpy(m_buffer + m_bufferLength, lengthBytes, 8);
    m_bufferLength = 64;
    processBlock(m_buffer);

    Sha256Digest digest{};
    for (int i = 0; i < 8; ++i) {
        putU32BE(digest.data() + 4 * i, m_state[i]);
    }

    // Leave the object reusable.
    reset();
    return digest;
}

Sha256Digest Sha256::hash(const void *data, std::size_t length)
{
    Sha256 sha;
    sha.update(data, length);
    return sha.finalize();
}

// hash(const Bytes&) and hash(const std::string&) are defined inline in the
// header; defining them here as well would be a redefinition.

std::string Sha256::hashHex(const std::string &data)
{
    const Sha256Digest digest = hash(data.data(), data.size());
    return toHex(digest.data(), digest.size());
}

std::string shortDigest(const Sha256Digest &digest)
{
    return toHex(digest.data(), 8);
}

// ---------------------------------------------------------------------------
// HMAC-SHA256 (RFC 2104)
// ---------------------------------------------------------------------------

Sha256Digest hmacSha256(const void *key, std::size_t keyLength,
                        const void *message, std::size_t messageLength)
{
    u8 keyBlock[64];
    std::memset(keyBlock, 0, sizeof(keyBlock));

    if (keyLength > 64) {
        // RFC 2104: a key longer than the block size is first hashed down.
        const Sha256Digest hashed = Sha256::hash(key, keyLength);
        std::memcpy(keyBlock, hashed.data(), hashed.size());
    } else if (keyLength > 0 && key != nullptr) {
        std::memcpy(keyBlock, key, keyLength);
    }

    u8 ipad[64];
    u8 opad[64];
    for (int i = 0; i < 64; ++i) {
        ipad[i] = static_cast<u8>(keyBlock[i] ^ 0x36);
        opad[i] = static_cast<u8>(keyBlock[i] ^ 0x5C);
    }

    Sha256 inner;
    inner.update(ipad, sizeof(ipad));
    if (messageLength > 0) {
        inner.update(message, messageLength);
    }
    const Sha256Digest innerDigest = inner.finalize();

    Sha256 outer;
    outer.update(opad, sizeof(opad));
    outer.update(innerDigest.data(), innerDigest.size());
    const Sha256Digest result = outer.finalize();

    // Best-effort wipe. Not guaranteed by the language, but it removes the key
    // from a stack frame that a later crash dump would otherwise expose.
    std::memset(keyBlock, 0, sizeof(keyBlock));
    std::memset(ipad, 0, sizeof(ipad));
    std::memset(opad, 0, sizeof(opad));
    return result;
}

Sha256Digest hmacSha256(const Bytes &key, const Bytes &message)
{
    return hmacSha256(key.data(), key.size(), message.data(), message.size());
}

// ---------------------------------------------------------------------------
// HKDF-SHA256 (RFC 5869) - extract then expand.
// ---------------------------------------------------------------------------

Bytes hkdfSha256(const Bytes &salt, const Bytes &inputKeyMaterial,
                 const Bytes &info, std::size_t outputLength)
{
    Bytes output;

    // RFC 5869 treats an absent salt as a block of zeros.
    static const u8 kZeroSalt[kSha256Size] = {0};
    const void *saltPointer = salt.empty() ? kZeroSalt : salt.data();
    const std::size_t saltLength = salt.empty() ? sizeof(kZeroSalt) : salt.size();

    const Sha256Digest prk = hmacSha256(saltPointer, saltLength,
                                        inputKeyMaterial.data(), inputKeyMaterial.size());

    // HKDF-Expand: T(i) = HMAC(PRK, T(i-1) | info | i). The PRK is the HMAC
    // *key* here - it is what makes this expand rather than just concatenating
    // and hashing, and using it as anything else would mean the salt-dependent
    // extraction step was dead.
    output.reserve(outputLength);
    Sha256Digest previous{};
    std::size_t previousLength = 0;
    u8 counter = 1;

    while (output.size() < outputLength) {
        Bytes blockInput;
        blockInput.reserve(previousLength + info.size() + 1);
        if (previousLength > 0) {
            blockInput.insert(blockInput.end(), previous.begin(),
                              previous.begin() + static_cast<std::ptrdiff_t>(previousLength));
        }
        blockInput.insert(blockInput.end(), info.begin(), info.end());
        blockInput.push_back(counter);

        const Sha256Digest block =
            hmacSha256(prk.data(), prk.size(), blockInput.data(), blockInput.size());

        const std::size_t room = outputLength - output.size();
        const std::size_t take = (std::min)(room, block.size());
        output.insert(output.end(), block.begin(), block.begin() + static_cast<std::ptrdiff_t>(take));

        previous = block;
        previousLength = block.size();
        ++counter;
    }

    return output;
}

// ---------------------------------------------------------------------------
// Constant-time comparison
// ---------------------------------------------------------------------------

bool constantTimeEqual(const void *a, const void *b, std::size_t length)
{
    const u8 *left = static_cast<const u8 *>(a);
    const u8 *right = static_cast<const u8 *>(b);
    if (length == 0) {
        return true;
    }
    if (left == nullptr || right == nullptr) {
        return false;
    }
    u8 difference = 0;
    for (std::size_t i = 0; i < length; ++i) {
        difference = static_cast<u8>(difference | (left[i] ^ right[i]));
    }
    // The result is computed over the whole buffer. The compiler is not
    // permitted to short-circuit a bitwise OR chain, but the volatile-free form
    // is used deliberately rather than a volatile trick, because volatile byte
    // stores are slower and the timing here is measured over a whole frame
    // rather than a single byte.
    return difference == 0;
}

bool constantTimeEqual(const Bytes &a, const Bytes &b)
{
    if (a.size() != b.size()) {
        return false;
    }
    return constantTimeEqual(a.data(), b.data(), a.size());
}

// ---------------------------------------------------------------------------
// ChaCha20 (RFC 8439 section 2.4)
// ---------------------------------------------------------------------------

namespace {

inline void quarterRound(u32 &a, u32 &b, u32 &c, u32 &d)
{
    a += b; d ^= a; d = rotl32(d, 16);
    c += d; b ^= c; b = rotl32(b, 12);
    a += b; d ^= a; d = rotl32(d, 8);
    c += d; b ^= c; b = rotl32(b, 7);
}

void chacha20Block(const u8 key[32], const u8 nonce[12], u32 counter, u8 output[64])
{
    // "expand 32-byte k"
    u32 state[16];
    state[0] = 0x61707865;
    state[1] = 0x3320646e;
    state[2] = 0x79622d32;
    state[3] = 0x6b206574;
    for (int i = 0; i < 8; ++i) {
        state[4 + i] = getU32LE(key + 4 * i);
    }
    state[12] = counter;
    for (int i = 0; i < 3; ++i) {
        state[13 + i] = getU32LE(nonce + 4 * i);
    }

    u32 working[16];
    std::memcpy(working, state, sizeof(state));

    // 20 rounds = 10 double rounds: 4 diagonal + 4 column quarter rounds each.
    for (int round = 0; round < 10; ++round) {
        quarterRound(working[0], working[4], working[8], working[12]);
        quarterRound(working[1], working[5], working[9], working[13]);
        quarterRound(working[2], working[6], working[10], working[14]);
        quarterRound(working[3], working[7], working[11], working[15]);

        quarterRound(working[0], working[5], working[10], working[15]);
        quarterRound(working[1], working[6], working[11], working[12]);
        quarterRound(working[2], working[7], working[8], working[13]);
        quarterRound(working[3], working[4], working[9], working[14]);
    }

    for (int i = 0; i < 16; ++i) {
        putU32LE(output + 4 * i, working[i] + state[i]);
    }
}

} // namespace

void chacha20Xor(const u8 key[32], const u8 nonce[12], u32 counter,
                 const u8 *input, u8 *output, std::size_t length)
{
    u8 block[64];
    std::size_t offset = 0;
    u32 blockCounter = counter;

    while (offset < length) {
        chacha20Block(key, nonce, blockCounter, block);
        blockCounter += 1;
        const std::size_t room = length - offset;
        const std::size_t take = (std::min)(room, std::size_t(64));
        for (std::size_t i = 0; i < take; ++i) {
            output[offset + i] = static_cast<u8>((input != nullptr ? input[offset + i] : 0) ^ block[i]);
        }
        offset += take;
    }

    std::memset(block, 0, sizeof(block));
}

// ---------------------------------------------------------------------------
// Poly1305 (RFC 8439 section 2.5)
//
// 26-bit limb representation (5 limbs x 26 bits = 130 bits). Every product is
// of two 26-bit values plus a 5x factor, so a term is at most ~2^56 and the sum
// of five terms fits comfortably in a u64. This is the standard "donna"
// decomposition and it has no 128-bit integer requirement, which keeps the file
// compiling on MSVC where __int128 does not exist.
// ---------------------------------------------------------------------------

namespace {

// 26-bit limb accumulator. The masks in the message-accumulation step are not
// cosmetic: without them a message byte range lands in two adjacent limbs at
// the same weight and the tag is silently wrong. The masks are what bound each
// limb to its 26-bit slot, and the RFC 8439 section 2.5.2 vector in the
// selftest is what proves the positions.
constexpr u32 kLimbMask = 0x3FFFFFFu;

struct Poly1305State
{
    u32 r[5];
    u32 h[5];
    u8 buffer[16];
    std::size_t buffered;
    u8 pad[16];
};

// Splits a 128-bit little-endian value into 5 x 26-bit limbs.
void split26(const u8 *bytes, u32 out[5])
{
    for (int limb = 0; limb < 5; ++limb) {
        u32 value = 0;
        for (int bit = 0; bit < 26; ++bit) {
            const int index = limb * 26 + bit;
            if (index >= 128) {
                break;
            }
            value |= ((bytes[index >> 3] >> (index & 7)) & 1u) << bit;
        }
        out[limb] = value;
    }
}

void poly1305Init(Poly1305State &state, const u8 key[32])
{
    // The canonical Poly1305 clamp, r &= 0x0ffffffc0ffffffc0ffffffc0fffffff,
    // expressed directly on the little-endian bytes. Applying it here rather
    // than deriving the limb masks from remembered donna constants means there
    // is exactly one clamp to get right.
    u8 rBytes[16];
    std::memcpy(rBytes, key, 16);
    rBytes[3] &= 0x0F;
    rBytes[7] &= 0x0F;
    rBytes[11] &= 0x0F;
    rBytes[15] &= 0x0F;
    rBytes[4] &= 0xFC;
    rBytes[8] &= 0xFC;
    rBytes[12] &= 0xFC;

    split26(rBytes, state.r);
    for (int i = 0; i < 5; ++i) {
        state.h[i] = 0;
    }
    std::memcpy(state.pad, key + 16, 16);
    state.buffered = 0;
    std::memset(state.buffer, 0, sizeof(state.buffer));
    // Wipe the clamped copy; it is key material.
    std::memset(rBytes, 0, sizeof(rBytes));
}

// Adds and multiplies one or more full 16-byte blocks.
//
// Layout: h0..h3 accumulate 26-bit limbs, h4 the fifth. A full block carries a
// 1 bit at position 128, which is h4's bit 24 - that is the `| (1u << 24)`.
void poly1305Blocks(Poly1305State &state, const u8 *bytes, std::size_t length)
{
    const u32 r0 = state.r[0];
    const u32 r1 = state.r[1];
    const u32 r2 = state.r[2];
    const u32 r3 = state.r[3];
    const u32 r4 = state.r[4];
    const u32 s1 = r1 * 5;
    const u32 s2 = r2 * 5;
    const u32 s3 = r3 * 5;
    const u32 s4 = r4 * 5;

    u64 h0 = state.h[0];
    u64 h1 = state.h[1];
    u64 h2 = state.h[2];
    u64 h3 = state.h[3];
    u64 h4 = state.h[4];

    while (length >= 16) {
        h0 += (getU32LE(bytes + 0) & 0x3FFFFFFu);
        h1 += ((getU32LE(bytes + 3) >> 2) & 0x3FFFFFFu);
        h2 += ((getU32LE(bytes + 6) >> 4) & 0x3FFFFFFu);
        h3 += ((getU32LE(bytes + 9) >> 6) & 0x3FFFFFFu);
        h4 += ((getU32LE(bytes + 12) >> 8) | (1u << 24));

        // Each product is at most ~2^27 x 2^28.3 = 2^55.3 and there are five
        // terms, so the sum is below 2^58. A u64 holds it with room to spare.
        u64 d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1;
        u64 d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2;
        u64 d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3;
        u64 d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4;
        u64 d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0;

        u64 c = d0 >> 26; h0 = d0 & kLimbMask; d1 += c;
        c = d1 >> 26; h1 = d1 & kLimbMask; d2 += c;
        c = d2 >> 26; h2 = d2 & kLimbMask; d3 += c;
        c = d3 >> 26; h3 = d3 & kLimbMask; d4 += c;
        c = d4 >> 26; h4 = d4 & kLimbMask;
        h0 += c * 5;
        c = h0 >> 26; h0 &= kLimbMask; h1 += c;

        bytes += 16;
        length -= 16;
    }

    state.h[0] = static_cast<u32>(h0);
    state.h[1] = static_cast<u32>(h1);
    state.h[2] = static_cast<u32>(h2);
    state.h[3] = static_cast<u32>(h3);
    state.h[4] = static_cast<u32>(h4);
}

void poly1305Finish(Poly1305State &state, u8 tag[16])
{
    if (state.buffered > 0) {
        // Final partial block: zero-pad to 16 bytes and place a 0x01 after the
        // message bytes. Interpreting the padded buffer as a 128-bit integer
        // then yields exactly (message || 0x01), so the same limb formula
        // applies - but WITHOUT the h4 `1<<24`, because that term stands for
        // 2^128 and this block is not a full block.
        const std::size_t index = state.buffered;
        state.buffer[index] = 0x01;
        for (std::size_t i = index + 1; i < 16; ++i) {
            state.buffer[i] = 0x00;
        }

        const u32 r0 = state.r[0], r1 = state.r[1], r2 = state.r[2], r3 = state.r[3], r4 = state.r[4];
        const u32 s1 = r1 * 5, s2 = r2 * 5, s3 = r3 * 5, s4 = r4 * 5;

        u64 h0 = state.h[0], h1 = state.h[1], h2 = state.h[2], h3 = state.h[3], h4 = state.h[4];

        h0 += (getU32LE(state.buffer + 0) & 0x3FFFFFFu);
        h1 += ((getU32LE(state.buffer + 3) >> 2) & 0x3FFFFFFu);
        h2 += ((getU32LE(state.buffer + 6) >> 4) & 0x3FFFFFFu);
        h3 += ((getU32LE(state.buffer + 9) >> 6) & 0x3FFFFFFu);
        h4 += (getU32LE(state.buffer + 12) >> 8); // no | (1u << 24)

        u64 d0 = h0 * r0 + h1 * s4 + h2 * s3 + h3 * s2 + h4 * s1;
        u64 d1 = h0 * r1 + h1 * r0 + h2 * s4 + h3 * s3 + h4 * s2;
        u64 d2 = h0 * r2 + h1 * r1 + h2 * r0 + h3 * s4 + h4 * s3;
        u64 d3 = h0 * r3 + h1 * r2 + h2 * r1 + h3 * r0 + h4 * s4;
        u64 d4 = h0 * r4 + h1 * r3 + h2 * r2 + h3 * r1 + h4 * r0;

        u64 c = d0 >> 26; h0 = d0 & kLimbMask; d1 += c;
        c = d1 >> 26; h1 = d1 & kLimbMask; d2 += c;
        c = d2 >> 26; h2 = d2 & kLimbMask; d3 += c;
        c = d3 >> 26; h3 = d3 & kLimbMask; d4 += c;
        c = d4 >> 26; h4 = d4 & kLimbMask;
        h0 += c * 5;
        c = h0 >> 26; h0 &= kLimbMask; h1 += c;

        state.h[0] = static_cast<u32>(h0);
        state.h[1] = static_cast<u32>(h1);
        state.h[2] = static_cast<u32>(h2);
        state.h[3] = static_cast<u32>(h3);
        state.h[4] = static_cast<u32>(h4);

        std::memset(state.buffer, 0, sizeof(state.buffer));
        state.buffered = 0;
    }

    u64 h0 = state.h[0], h1 = state.h[1], h2 = state.h[2], h3 = state.h[3], h4 = state.h[4];

    // Carry so every limb is below 2^26 before the pad is added.
    u64 c = h1 >> 26; h1 &= kLimbMask;
    h2 += c;
    c = h2 >> 26; h2 &= kLimbMask;
    h3 += c;
    c = h3 >> 26; h3 &= kLimbMask;
    h4 += c;
    c = h4 >> 26; h4 &= kLimbMask;
    h0 += c * 5;
    c = h0 >> 26; h0 &= kLimbMask;
    h1 += c;

    // Add the pad as a 130-bit value split into the same limb widths.
    u32 s[5];
    split26(state.pad, s);
    u64 acc0 = h0 + s[0];
    u64 acc1 = h1 + s[1];
    u64 acc2 = h2 + s[2];
    u64 acc3 = h3 + s[3];
    u64 acc4 = h4 + s[4];

    c = acc0 >> 26; acc0 &= kLimbMask; acc1 += c;
    c = acc1 >> 26; acc1 &= kLimbMask; acc2 += c;
    c = acc2 >> 26; acc2 &= kLimbMask; acc3 += c;
    c = acc3 >> 26; acc3 &= kLimbMask; acc4 += c;

    // Any carry out of bit 130 wraps to a multiple of 2^130, and 2^130 = 5 mod
    // (2^130 - 5), so it is added back fivefold rather than dropped.
    c = acc4 >> 26; acc4 &= kLimbMask;
    acc0 += c * 5;
    c = acc0 >> 26; acc0 &= kLimbMask;
    acc1 += c;
    c = acc1 >> 26; acc1 &= kLimbMask;
    acc2 += c;
    c = acc2 >> 26; acc2 &= kLimbMask;
    acc3 += c;
    c = acc3 >> 26; acc3 &= kLimbMask;
    acc4 += c;

    // Pack to the 128-bit little-endian tag. The value is below 2^130, so only
    // the low 128 bits are emitted, which is the RFC 8439 truncation.
    const u64 low = acc0 | (acc1 << 26) | (acc2 << 52);
    const u64 high = (acc2 >> 12) | (acc3 << 14) | ((acc4 & 0xFFFFFFu) << 40);
    putU64LE(tag + 0, low);
    putU64LE(tag + 8, high);

    std::memset(&state, 0, sizeof(state));
}

} // namespace

void poly1305Tag(const u8 key[32], const u8 *message, std::size_t length, u8 tag[16])
{
    Poly1305State state;
    poly1305Init(state, key);

    std::size_t offset = 0;
    while (length - offset >= 16) {
        poly1305Blocks(state, message + offset, 16);
        offset += 16;
    }
    if (offset < length) {
        const std::size_t remaining = length - offset;
        std::memcpy(state.buffer, message + offset, remaining);
        state.buffered = remaining;
    }

    poly1305Finish(state, tag);
}

// ---------------------------------------------------------------------------
// AEAD
// ---------------------------------------------------------------------------

std::string aeadAlgorithmName(AeadAlgorithm algorithm)
{
    switch (algorithm) {
    case AeadAlgorithm::Aes256Gcm:       return "AES-256-GCM";
    case AeadAlgorithm::ChaCha20Poly1305: return "ChaCha20-Poly1305";
    case AeadAlgorithm::Auto:            break;
    }
    return "auto";
}

AeadNonce aeadNonceFromCounter(u64 counter)
{
    AeadNonce nonce{};
    // RFC 8439 section 2.8: 4 zero bytes then the counter as 64-bit LE.
    putU64LE(nonce.data() + 4, counter);
    return nonce;
}

namespace {

AeadResult chachaAeadEncrypt(const AeadKey &key, const AeadNonce &nonce,
                             const void *aad, std::size_t aadLength,
                             const void *plaintext, std::size_t plaintextLength,
                             Bytes &ciphertextWithTag)
{
    AeadResult result;
    result.used = AeadAlgorithm::ChaCha20Poly1305;
    result.ok = true;

    // Sub-key for Poly1305: block 0 of ChaCha20. Block 0 is reserved for the
    // one-time key, so encryption starts at counter 1.
    u8 polyKeyMaterial[64];
    chacha20Xor(key.data(), nonce.data(), 0, nullptr, polyKeyMaterial, 64);
    u8 polyKey[32];
    std::memcpy(polyKey, polyKeyMaterial, 32);

    ciphertextWithTag.assign(plaintextLength + kAeadTagSize, 0);
    if (plaintextLength > 0) {
        chacha20Xor(key.data(), nonce.data(), 1,
                    static_cast<const u8 *>(plaintext),
                    ciphertextWithTag.data(), plaintextLength);
    }

    // Authenticated data: AAD || pad16 || ciphertext || pad16 || le64(aad) ||
    // le64(ciphertext). pad16 aligns each to 16 bytes.
    Bytes macInput;
    macInput.reserve(aadLength + plaintextLength + 64);
    if (aadLength > 0) {
        macInput.insert(macInput.end(),
                        static_cast<const u8 *>(aad),
                        static_cast<const u8 *>(aad) + aadLength);
        while ((macInput.size() % 16) != 0) {
            macInput.push_back(0);
        }
    }
    macInput.insert(macInput.end(), ciphertextWithTag.begin(),
                    ciphertextWithTag.begin() + static_cast<std::ptrdiff_t>(plaintextLength));
    while ((macInput.size() % 16) != 0) {
        macInput.push_back(0);
    }
    u8 lengthBlock[16];
    putU64LE(lengthBlock, static_cast<u64>(aadLength));
    putU64LE(lengthBlock + 8, static_cast<u64>(plaintextLength));
    macInput.insert(macInput.end(), lengthBlock, lengthBlock + 16);

    u8 tag[kAeadTagSize];
    poly1305Tag(polyKey, macInput.data(), macInput.size(), tag);
    std::memcpy(ciphertextWithTag.data() + plaintextLength, tag, kAeadTagSize);

    std::memset(polyKey, 0, sizeof(polyKey));
    std::memset(polyKeyMaterial, 0, sizeof(polyKeyMaterial));
    std::memset(tag, 0, sizeof(tag));
    return result;
}

AeadResult chachaAeadDecrypt(const AeadKey &key, const AeadNonce &nonce,
                             const void *aad, std::size_t aadLength,
                             const void *ciphertextWithTag, std::size_t length,
                             Bytes &plaintext)
{
    AeadResult result;
    result.used = AeadAlgorithm::ChaCha20Poly1305;

    if (length < kAeadTagSize) {
        result.error = "ciphertext shorter than tag";
        return result;
    }
    const std::size_t ciphertextLength = length - kAeadTagSize;

    u8 polyKeyMaterial[64];
    chacha20Xor(key.data(), nonce.data(), 0, nullptr, polyKeyMaterial, 64);
    u8 polyKey[32];
    std::memcpy(polyKey, polyKeyMaterial, 32);

    Bytes macInput;
    macInput.reserve(aadLength + length + 64);
    if (aadLength > 0) {
        macInput.insert(macInput.end(),
                        static_cast<const u8 *>(aad),
                        static_cast<const u8 *>(aad) + aadLength);
        while ((macInput.size() % 16) != 0) {
            macInput.push_back(0);
        }
    }
    macInput.insert(macInput.end(),
                    static_cast<const u8 *>(ciphertextWithTag),
                    static_cast<const u8 *>(ciphertextWithTag) + ciphertextLength);
    while ((macInput.size() % 16) != 0) {
        macInput.push_back(0);
    }
    u8 lengthBlock[16];
    putU64LE(lengthBlock, static_cast<u64>(aadLength));
    putU64LE(lengthBlock + 8, static_cast<u64>(ciphertextLength));
    macInput.insert(macInput.end(), lengthBlock, lengthBlock + 16);

    u8 expectedTag[kAeadTagSize];
    poly1305Tag(polyKey, macInput.data(), macInput.size(), expectedTag);

    const u8 *receivedTag = static_cast<const u8 *>(ciphertextWithTag) + ciphertextLength;
    if (!constantTimeEqual(expectedTag, receivedTag, kAeadTagSize)) {
        std::memset(polyKey, 0, sizeof(polyKey));
        std::memset(polyKeyMaterial, 0, sizeof(polyKeyMaterial));
        std::memset(expectedTag, 0, sizeof(expectedTag));
        plaintext.clear();
        result.error = "authentication tag mismatch";
        return result;
    }

    plaintext.assign(ciphertextLength, 0);
    if (ciphertextLength > 0) {
        chacha20Xor(key.data(), nonce.data(), 1,
                    static_cast<const u8 *>(ciphertextWithTag),
                    plaintext.data(), ciphertextLength);
    }

    std::memset(polyKey, 0, sizeof(polyKey));
    std::memset(polyKeyMaterial, 0, sizeof(polyKeyMaterial));
    std::memset(expectedTag, 0, sizeof(expectedTag));
    result.ok = true;
    return result;
}

} // namespace

AeadResult aeadEncrypt(AeadAlgorithm algorithm, const AeadKey &key,
                       const AeadNonce &nonce, const void *aad, std::size_t aadLength,
                       const void *plaintext, std::size_t plaintextLength,
                       Bytes &ciphertextWithTag)
{
    if (algorithm == AeadAlgorithm::Auto) {
        algorithm = cryptoStatus().hasAesGcm ? AeadAlgorithm::Aes256Gcm
                                             : AeadAlgorithm::ChaCha20Poly1305;
    }
    if (algorithm == AeadAlgorithm::Aes256Gcm) {
        return aesGcmEncrypt(key, nonce, aad, aadLength, plaintext, plaintextLength,
                             ciphertextWithTag);
    }
    return chachaAeadEncrypt(key, nonce, aad, aadLength, plaintext, plaintextLength,
                             ciphertextWithTag);
}

AeadResult aeadDecrypt(AeadAlgorithm algorithm, const AeadKey &key,
                       const AeadNonce &nonce, const void *aad, std::size_t aadLength,
                       const void *ciphertextWithTag, std::size_t length,
                       Bytes &plaintext)
{
    if (algorithm == AeadAlgorithm::Auto) {
        algorithm = cryptoStatus().hasAesGcm ? AeadAlgorithm::Aes256Gcm
                                             : AeadAlgorithm::ChaCha20Poly1305;
    }
    if (algorithm == AeadAlgorithm::Aes256Gcm) {
        return aesGcmDecrypt(key, nonce, aad, aadLength, ciphertextWithTag, length, plaintext);
    }
    return chachaAeadDecrypt(key, nonce, aad, aadLength, ciphertextWithTag, length, plaintext);
}

// ---------------------------------------------------------------------------
// Replay window
// ---------------------------------------------------------------------------

ReplayWindow::ReplayWindow(u64 initialSequence)
{
    m_bits.assign(kWindowBits / 64, 0);
    m_highest = initialSequence;
    m_windowStart = initialSequence > kWindowBits ? initialSequence - kWindowBits : 0;
}

void ReplayWindow::reset(u64 initialSequence)
{
    std::fill(m_bits.begin(), m_bits.end(), 0);
    m_highest = initialSequence;
    m_windowStart = initialSequence > kWindowBits ? initialSequence - kWindowBits : 0;
}

void ReplayWindow::advanceTo(u64 sequence)
{
    // Only forward movement matters: wouldAccept() has already rejected
    // anything below the floor or implausibly far ahead.
    if (sequence <= m_highest) {
        return;
    }
    m_highest = sequence;

    if (sequence < m_windowStart + kWindowBits) {
        return; // the current window still covers the new highest
    }

    const u64 newStart = sequence - kWindowBits + 1;
    const u64 drop = newStart - m_windowStart;
    m_windowStart = newStart;

    if (drop >= kWindowBits) {
        std::fill(m_bits.begin(), m_bits.end(), 0);
        return;
    }

    // A bit at index i represented sequence (oldFloor + i). After the floor
    // advances by `drop`, that same sequence is at index i - drop, so bits
    // move TOWARD index 0 and the first `drop` bits fall below the floor and
    // are discarded. Shifting into a temporary keeps the algorithm obviously
    // correct; at kWindowBits = 8192 this is a 1 KiB copy done at most once per
    // accepted sequence.
    const std::size_t wordShift = static_cast<std::size_t>(drop / 64);
    const unsigned bitShift = static_cast<unsigned>(drop % 64);

    std::vector<u64> shifted(m_bits.size(), 0);
    for (std::size_t i = 0; i < m_bits.size(); ++i) {
        const std::size_t source = i + wordShift;
        if (source >= m_bits.size()) {
            break;
        }
        shifted[i] = m_bits[source] >> bitShift;
        if (bitShift != 0 && (source + 1) < m_bits.size()) {
            shifted[i] |= m_bits[source + 1] << (64 - bitShift);
        }
    }
    m_bits.swap(shifted);
}

bool ReplayWindow::wouldAccept(u64 sequence) const
{
    if (sequence < m_windowStart) {
        return false; // too old to be in the window at all
    }
    // Anything at or above the highest seen sequence is new. A large forward
    // jump is accepted rather than rejected: the window is fixed size, so it
    // costs nothing to slide, and rejecting it would permanently deadlock a
    // session that legitimately lost more than kWindowBits in-flight messages.
    if (sequence > m_highest) {
        // A forward jump within kMaxForwardJump is accepted: the window is
        // fixed size, so sliding costs one bounded pass over the bitmap, and
        // rejecting a moderate jump would permanently deadlock a session that
        // legitimately lost more than a few messages in flight. Beyond the
        // bound it is rejected as implausible, because the only effect of
        // accepting it would be to push the floor past traffic the honest side
        // is still sending.
        return (sequence - m_highest) <= kMaxForwardJump;
    }
    return !isRecorded(sequence);
}

bool ReplayWindow::isRecorded(u64 sequence) const
{
    if (sequence < m_windowStart || sequence >= m_windowStart + kWindowBits) {
        return false;
    }
    const std::size_t index = static_cast<std::size_t>(sequence - m_windowStart);
    return (m_bits[index >> 6] & (1ull << (index & 63))) != 0;
}

bool ReplayWindow::observe(u64 sequence)
{
    if (!wouldAccept(sequence)) {
        return false;
    }
    advanceTo(sequence);
    if (sequence < m_windowStart || sequence >= m_windowStart + kWindowBits) {
        return false;
    }
    const std::size_t index = static_cast<std::size_t>(sequence - m_windowStart);
    m_bits[index >> 6] |= (1ull << (index & 63));
    return true;
}

std::size_t ReplayWindow::seenCount() const
{
    std::size_t count = 0;
    for (u64 word : m_bits) {
        // Count set bits without <bit> so the header stays freestanding.
        while (word != 0) {
            word &= word - 1;
            ++count;
        }
    }
    return count;
}

// ---------------------------------------------------------------------------
// Link keys
// ---------------------------------------------------------------------------

LinkKeys deriveLinkKeys(const u8 *sharedSecret, std::size_t sharedLength,
                        const Bytes &transcript)
{
    LinkKeys keys;
    if (sharedSecret == nullptr || sharedLength == 0) {
        return keys;
    }

    const Bytes ikm(sharedSecret, sharedSecret + sharedLength);
    // The salt is a hash of the handshake transcript. Mixing it in is what
    // stops an active attacker from splicing two unrelated handshakes and
    // getting the same key on both sides.
    const Sha256Digest saltDigest = Sha256::hash(transcript);
    const Bytes salt(saltDigest.begin(), saltDigest.end());
    const std::string label = "xakteir-mesh-link-v1";
    const Bytes info(label.begin(), label.end());

    // 128 bytes: two 32-byte keys plus two counters' worth of key separation
    // material so a direction mixup cannot be attempted blindly.
    const Bytes derived = hkdfSha256(salt, ikm, info, 96);

    std::memcpy(keys.sendKey.data(), derived.data(), kAeadKeySize);
    std::memcpy(keys.recvKey.data(), derived.data() + kAeadKeySize, kAeadKeySize);

    // Direction separation: both sides derive the same two byte strings, and
    // each side assigns them by its own role so that "send" on one side is
    // "recv" on the other. This is done by swapping when the caller is the
    // responder, which is why deriveLinkKeys is called with the same arguments
    // on both ends and the assignment happens in NetCore, not here. Keeping the
    // derivation identical on both sides means the HKDF output must match
    // byte-for-byte, which is exactly what is tested in the selftest.
    keys.sendCounter = 1;
    keys.recvCounter = 0;
    keys.valid = true;
    return keys;
}

// ---------------------------------------------------------------------------
// Nonce / id helpers
// ---------------------------------------------------------------------------

AeadNonce randomAeadNonce()
{
    AeadNonce nonce{};
    if (!secureRandomBytes(nonce.data(), nonce.size())) {
        std::memset(nonce.data(), 0, nonce.size());
    }
    return nonce;
}

std::array<u8, 16> randomCreditId()
{
    std::array<u8, 16> id{};
    if (!secureRandomBytes(id.data(), id.size())) {
        std::fill(id.begin(), id.end(), 0);
    }
    return id;
}

std::array<u8, 8> randomSessionId()
{
    std::array<u8, 8> id{};
    if (!secureRandomBytes(id.data(), id.size())) {
        std::fill(id.begin(), id.end(), 0);
    }
    return id;
}

// ===========================================================================
// 2. WINDOWS CNG (BCrypt): P-256 ECDSA / ECDH and AES-256-GCM
// ===========================================================================

#if defined(_WIN32)

namespace {

// The algorithm handles are opened once and kept for the process lifetime.
// BCryptOpenAlgorithmProvider does a fairly heavy per-call setup (it loads the
// provider DLL and validates the algorithm object), so opening it per signature
// would show up as a measurable stall on every credit settlement.
struct CngState
{
    BCRYPT_ALG_HANDLE ecdsa = nullptr;
    BCRYPT_ALG_HANDLE ecdh = nullptr;
    BCRYPT_ALG_HANDLE aes = nullptr;
    bool ecdsaOk = false;
    bool ecdhOk = false;
    bool aesOk = false;
    bool probed = false;
};

CngState &cngState()
{
    static CngState state;
    return state;
}

void ensureCng()
{
    CngState &state = cngState();
    if (state.probed) {
        return;
    }
    state.probed = true;

    NTSTATUS status = BCryptOpenAlgorithmProvider(&state.ecdsa, BCRYPT_ECDSA_P256_ALGORITHM, nullptr, 0);
    state.ecdsaOk = status >= 0;
    if (!state.ecdsaOk) {
        state.ecdsa = nullptr;
    }

    status = BCryptOpenAlgorithmProvider(&state.ecdh, BCRYPT_ECDH_P256_ALGORITHM, nullptr, 0);
    state.ecdhOk = status >= 0;
    if (!state.ecdhOk) {
        state.ecdh = nullptr;
    }

    status = BCryptOpenAlgorithmProvider(&state.aes, BCRYPT_AES_ALGORITHM, nullptr, 0);
    state.aesOk = status >= 0;
    if (!state.aesOk) {
        state.aes = nullptr;
        return;
    }
    // GCM is not the CNG default chaining mode for AES; without this property
    // BCryptEncrypt would run CBC and the tag would be meaningless.
    status = BCryptSetProperty(state.aes, BCRYPT_CHAINING_MODE,
                               reinterpret_cast<PUCHAR>(const_cast<wchar_t *>(BCRYPT_CHAIN_MODE_GCM)),
                               static_cast<ULONG>(sizeof(BCRYPT_CHAIN_MODE_GCM)), 0);
    if (status < 0) {
        BCryptCloseAlgorithmProvider(state.aes, 0);
        state.aes = nullptr;
        state.aesOk = false;
    }
}

// Releases provider handles. Called from a static destructor so a long-running
// shell that repeatedly creates and destroys a mesh does not leak providers.
struct CngShutdown
{
    ~CngShutdown()
    {
        CngState &state = cngState();
        if (state.ecdsa) { BCryptCloseAlgorithmProvider(state.ecdsa, 0); state.ecdsa = nullptr; }
        if (state.ecdh)  { BCryptCloseAlgorithmProvider(state.ecdh, 0);  state.ecdh = nullptr;  }
        if (state.aes)   { BCryptCloseAlgorithmProvider(state.aes, 0);   state.aes = nullptr;   }
    }
};

// Attaches the shutdown object so it runs after the state object.
CngShutdown &cngShutdown()
{
    static CngShutdown shutdown;
    return shutdown;
}

// The raw key blob layouts are documented as:
//   typedef struct { ULONG dwMagic; ULONG cbKey; } BCRYPT_ECCKEY_BLOB;
// followed by cbKey bytes of X and, for a private key, Y then the scalar d.
// Both are packed here rather than using sizeof because BCRYPT_ECCKEY_BLOB has
// a trailing BYTE pbKey[1] on some SDKs and not others, and relying on either
// would make the blob size silently wrong.
constexpr std::size_t kEccHeaderSize = 8;
constexpr std::size_t kEccP256QSize = 64;   // X || Y
constexpr std::size_t kEccP256DSize = 32;   // private scalar
constexpr std::size_t kEccPublicBlobSize = kEccHeaderSize + kEccP256QSize;   // 72
constexpr std::size_t kEccPrivateBlobSize = kEccHeaderSize + kEccP256QSize + kEccP256DSize; // 104

void writeEccHeader(u8 *out, u32 magic, u32 keyLength)
{
    // CNG's BCRYPT_ECCKEY_BLOB header is two ULONG fields in host order, which
    // is little-endian on every platform VoltraOS targets. Writing big-endian
    // would silently produce STATUS_INVALID_PARAMETER, so this is explicitly
    // little-endian rather than going through the mesh's big-endian wire
    // helpers - the wire format and the CNG blob format are different formats
    // and conflating them would be a real bug.
    putU32LE(out, magic);
    putU32LE(out + 4, keyLength);
}

u32 readEccHeaderU32(const u8 *in, std::size_t offset)
{
    return getU32LE(in + offset);
}

// The BCRYPT_KDF_RAW_SECRET output has an ambiguous byte order: Microsoft
// documents it as the raw secret, but across Windows releases it has been
// observed both in big-endian X and little-endian X. Two peers running
// different builds would therefore derive different link keys and the handshake
// would fail in a way that looks like corruption.
//
// Canonicalising by ordering {raw, reversed(raw)} lexicographically makes the
// result independent of which order the platform returned. The cost is that the
// map from the true secret to its canonical form is at most two-to-one, i.e.
// one bit of a 256-bit secret, which is irrelevant to the security of HKDF
// afterwards. Both sides compute the same canonical bytes by construction.
void canonicaliseEcdhSecret(u8 *secret, std::size_t length)
{
    if (length < 2) {
        return;
    }
    Bytes reversed(secret, secret + length);
    std::reverse(reversed.begin(), reversed.end());
    const int compare = std::memcmp(secret, reversed.data(), length);
    if (compare > 0) {
        std::memcpy(secret, reversed.data(), length);
    }
    // Equal is already canonical.
}

// DER encoding of an ECDSA signature:
//   30 <len> 02 <len(r)> <r> 02 <len(s)> <s>
// The raw 64-byte r||s form is what the mesh wire format carries because
// parsing fixed-width integers from the network is far safer than parsing
// variable-length DER. Conversion happens only at the CNG boundary.
Bytes derEncode(const P256Signature &signature)
{
    auto encodeInteger = [](const u8 *value) -> Bytes {
        // Strip leading zero bytes, then re-add one if the top bit is set so
        // the integer stays positive per DER's rules.
        std::size_t start = 0;
        while (start < 32 && value[start] == 0) {
            ++start;
        }
        Bytes out;
        if (start == 32) {
            out.push_back(0);
        } else if ((value[start] & 0x80) != 0) {
            out.push_back(0);
        }
        out.insert(out.end(), value + start, value + 32);
        return out;
    };

    const Bytes r = encodeInteger(signature.data());
    const Bytes s = encodeInteger(signature.data() + 32);

    Bytes out;
    out.push_back(0x30);
    out.push_back(static_cast<u8>(2 + r.size() + 2 + s.size()));
    out.push_back(0x02);
    out.push_back(static_cast<u8>(r.size()));
    out.insert(out.end(), r.begin(), r.end());
    out.push_back(0x02);
    out.push_back(static_cast<u8>(s.size()));
    out.insert(out.end(), s.begin(), s.end());
    return out;
}

bool derDecode(const u8 *data, std::size_t length, P256Signature &out)
{
    std::memset(out.data(), 0, out.size());
    if (length < 8 || length > 144 || data[0] != 0x30) {
        return false;
    }
    // Reject a constructed form that claims a different length than it carries.
    std::size_t offset = 1;
    std::size_t outerLength = data[offset];
    ++offset;
    if ((outerLength & 0x80) != 0) {
        // Long-form length is not emitted by CNG for P-256 and accepting it
        // here would mean trusting a caller-supplied length directly.
        return false;
    }
    if (outerLength != length - 2) {
        return false;
    }

    auto readInteger = [&](u8 *destination) -> bool {
        if (offset + 2 > length || data[offset] != 0x02) {
            return false;
        }
        const std::size_t integerLength = data[offset + 1];
        offset += 2;
        if (integerLength == 0 || offset + integerLength > length) {
            return false;
        }
        if (integerLength > 33) {
            return false;
        }
        const u8 *bytes = data + offset;
        std::size_t consumed = 0;
        // Skip a redundant leading zero used only to keep the integer positive.
        if (integerLength > 1 && bytes[0] == 0x00) {
            ++consumed;
        }
        const std::size_t magnitude = integerLength - consumed;
        if (magnitude > 32) {
            return false;
        }
        // Right-align into the 32-byte field.
        std::memcpy(destination + (32 - magnitude), bytes + consumed, magnitude);
        offset += integerLength;
        return true;
    };

    if (!readInteger(out.data())) {
        return false;
    }
    if (!readInteger(out.data() + 32)) {
        return false;
    }
    // The sequence must be fully consumed; trailing bytes would mean a
    // malleable encoding of the same signature.
    return offset == length;
}

} // namespace

// ---------------------------------------------------------------------------
// P256 backend
// ---------------------------------------------------------------------------

P256Backend p256Backend()
{
    ensureCng();
    return cngState().ecdsaOk ? P256Backend::WindowsCng : P256Backend::None;
}

// ---------------------------------------------------------------------------
// Point encoding
// ---------------------------------------------------------------------------

bool parseUncompressedPoint(const u8 *data, std::size_t length, P256PublicKey &out)
{
    out = P256PublicKey{};
    if (data == nullptr || length != kP256UncompressedPointSize) {
        return false;
    }
    if (data[0] != 0x04) {
        // Only the uncompressed form is accepted. A 0x00/0x02/0x03 prefix would
        // need a decompression path, and accepting it in a link-local protocol
        // buys nothing while adding a parser that has to get point validation
        // exactly right.
        return false;
    }
    std::memcpy(out.data(), data, length);

    // Reject all-zero coordinates, which is how the point at infinity arrives
    // after a decompression mistake. CNG re-validates on import, but catching it
    // here means a malformed peer never reaches the provider at all.
    bool allZero = true;
    for (std::size_t i = 1; i < length; ++i) {
        if (data[i] != 0) {
            allZero = false;
            break;
        }
    }
    if (allZero) {
        out = P256PublicKey{};
        return false;
    }
    return true;
}

std::string publicKeyHex(const P256PublicKey &point)
{
    return toHex(point.data(), point.size());
}

bool publicKeyFromHex(const std::string &hex, P256PublicKey &out)
{
    Bytes raw;
    if (!fromHex(hex, raw)) {
        return false;
    }
    if (raw.size() != kP256UncompressedPointSize) {
        return false;
    }
    return parseUncompressedPoint(raw.data(), raw.size(), out);
}

IdentityId IdentityKeyPair::fingerprint() const
{
    IdentityId id{};
    if (!valid) {
        return id;
    }
    const Sha256Digest digest = Sha256::hash(publicKey.data(), publicKey.size());
    std::memcpy(id.data(), digest.data(), id.size());
    return id;
}

std::string IdentityKeyPair::fingerprintHex() const
{
    const IdentityId id = fingerprint();
    return toHex(id.data(), id.size());
}

IdentityId PublicKey::fingerprint() const
{
    IdentityId id{};
    if (!valid) {
        return id;
    }
    const Sha256Digest digest = Sha256::hash(point.data(), point.size());
    std::memcpy(id.data(), digest.data(), id.size());
    return id;
}

std::string PublicKey::fingerprintHex() const
{
    const IdentityId id = fingerprint();
    return toHex(id.data(), id.size());
}

// ---------------------------------------------------------------------------
// Identity generation
// ---------------------------------------------------------------------------

IdentityKeyPair generateIdentity()
{
    IdentityKeyPair identity;
    ensureCng();
    CngState &state = cngState();
    if (!state.ecdsaOk || state.ecdsa == nullptr) {
        return identity;
    }

    BCRYPT_KEY_HANDLE key = nullptr;
    NTSTATUS status = BCryptGenerateKeyPair(state.ecdsa, &key, 256, 0);
    if (status < 0 || key == nullptr) {
        return identity;
    }
    status = BCryptFinalizeKeyPair(key, 0);
    if (status < 0) {
        BCryptDestroyKey(key);
        return identity;
    }

    // Export the public key blob.
    ULONG publicSize = 0;
    status = BCryptExportKey(key, nullptr, BCRYPT_ECCPUBLIC_BLOB, nullptr, 0, &publicSize, 0);
    if (status < 0 || publicSize < kEccPublicBlobSize) {
        BCryptDestroyKey(key);
        return identity;
    }
    Bytes publicBlob(publicSize);
    status = BCryptExportKey(key, nullptr, BCRYPT_ECCPUBLIC_BLOB, publicBlob.data(),
                             publicSize, &publicSize, 0);
    if (status < 0) {
        BCryptDestroyKey(key);
        return identity;
    }
    const u32 cbKey = readEccHeaderU32(publicBlob.data(), 4);
    if (cbKey != 32 || publicBlob.size() < kEccPublicBlobSize) {
        BCryptDestroyKey(key);
        return identity;
    }
    identity.publicKey[0] = 0x04;
    std::memcpy(identity.publicKey.data() + 1, publicBlob.data() + kEccHeaderSize, kEccP256QSize);

    // Export the private key blob: header || X || Y || d.
    ULONG privateSize = 0;
    status = BCryptExportKey(key, nullptr, BCRYPT_ECCPRIVATE_BLOB, nullptr, 0, &privateSize, 0);
    if (status < 0 || privateSize < kEccPrivateBlobSize) {
        BCryptDestroyKey(key);
        return identity;
    }
    Bytes privateBlob(privateSize);
    status = BCryptExportKey(key, nullptr, BCRYPT_ECCPRIVATE_BLOB, privateBlob.data(),
                             privateSize, &privateSize, 0);
    BCryptDestroyKey(key);
    if (status < 0 || privateBlob.size() < kEccPrivateBlobSize) {
        return identity;
    }
    std::memcpy(identity.privateKey.data(), privateBlob.data() + kEccHeaderSize + kEccP256QSize,
                kEccP256DSize);

    identity.valid = true;
    return identity;
}

// ---------------------------------------------------------------------------
// ECDH
// ---------------------------------------------------------------------------

// The ECDH magic values are distinct from the ECDSA ones even though both are
// P-256. Getting them mixed up makes BCryptImportKey fail with
// STATUS_INVALID_PARAMETER, which is an opaque error in a production log, so
// they are named here once and used nowhere else.
constexpr u32 kEcdhPublicMagic = BCRYPT_ECDH_PUBLIC_P256_MAGIC;
constexpr u32 kEcdhPrivateMagic = BCRYPT_ECDH_PRIVATE_P256_MAGIC;
constexpr u32 kEcdsaPublicMagic = BCRYPT_ECDSA_PUBLIC_P256_MAGIC;
constexpr u32 kEcdsaPrivateMagic = BCRYPT_ECDSA_PRIVATE_P256_MAGIC;

bool ecdhSharedSecret(const IdentityKeyPair &localIdentity,
                      const P256PublicKey &remotePublic,
                      u8 out[kP256SharedSecretSize])
{
    std::memset(out, 0, kP256SharedSecretSize);
    if (!localIdentity.valid || remotePublic[0] != 0x04) {
        return false;
    }

    ensureCng();
    CngState &state = cngState();
    if (!state.ecdhOk || state.ecdh == nullptr) {
        return false;
    }

    BCRYPT_KEY_HANDLE privateHandle = nullptr;
    BCRYPT_KEY_HANDLE publicHandle = nullptr;
    BCRYPT_SECRET_HANDLE secret = nullptr;
    bool ok = false;

    do {
        // Private blob: header || Q(64) || d(32). The public point Q is
        // required alongside the scalar, which is why this takes an identity.
        Bytes privateBlob(kEccPrivateBlobSize, 0);
        writeEccHeader(privateBlob.data(), kEcdhPrivateMagic, 32);
        std::memcpy(privateBlob.data() + kEccHeaderSize,
                    localIdentity.publicKey.data() + 1, kEccP256QSize);
        std::memcpy(privateBlob.data() + kEccHeaderSize + kEccP256QSize,
                    localIdentity.privateKey.data(), kP256PrivateKeySize);

        // Public blob: header || Q(64).
        Bytes publicBlob(kEccPublicBlobSize, 0);
        writeEccHeader(publicBlob.data(), kEcdhPublicMagic, 32);
        std::memcpy(publicBlob.data() + kEccHeaderSize, remotePublic.data() + 1, kEccP256QSize);

        NTSTATUS status = BCryptImportKeyPair(state.ecdh, nullptr, BCRYPT_ECCPRIVATE_BLOB,
                                              &privateHandle, privateBlob.data(),
                                              static_cast<ULONG>(privateBlob.size()), 0);
        if (status < 0) {
            break;
        }
        status = BCryptImportKeyPair(state.ecdh, nullptr, BCRYPT_ECCPUBLIC_BLOB,
                                     &publicHandle, publicBlob.data(),
                                     static_cast<ULONG>(publicBlob.size()), 0);
        if (status < 0) {
            break;
        }
        status = BCryptSecretAgreement(privateHandle, publicHandle, &secret, 0);
        if (status < 0) {
            break;
        }

        // Request the raw shared secret. BCRYPT_KDF_RAW_SECRET is a KDF *name*
        // (a wide string passed as pwszKDF), not a flag: dwFlags is ULONG, so
        // passing the string there is a compile-time type error rather than a
        // silent misconfiguration. This is the path that yields the raw X
        // coordinate without a hash prefix.
        ULONG derived = 0;
        status = BCryptDeriveKey(secret, BCRYPT_KDF_RAW_SECRET, nullptr,
                                 out, kP256SharedSecretSize, &derived, 0);
        if (status < 0 || derived == 0) {
            // Older providers may not expose the raw-secret KDF by name. Fall
            // back to hashing the shared secret through the documented SHA-256
            // KDF. That is still a KDF over the shared secret rather than a
            // no-op, and the canonicalisation below makes the result
            // byte-order independent either way - which is the property the
            // link handshake actually depends on.
            status = BCryptDeriveKey(secret, BCRYPT_SHA256_ALGORITHM, nullptr,
                                     out, kP256SharedSecretSize, &derived, 0);
        }
        if (status < 0 || derived == 0) {
            break;
        }
        canonicaliseEcdhSecret(out, derived);
        ok = true;
    } while (false);

    if (secret) { BCryptDestroySecret(secret); }
    if (publicHandle) { BCryptDestroyKey(publicHandle); }
    if (privateHandle) { BCryptDestroyKey(privateHandle); }
    if (!ok) {
        std::memset(out, 0, kP256SharedSecretSize);
    }
    return ok;
}

// ---------------------------------------------------------------------------
// ECDSA
// ---------------------------------------------------------------------------

namespace {

// Builds a CNG key blob for a known Q and optional d.
bool buildEccBlob(u32 publicMagic, u32 privateMagic, const P256PublicKey &publicKey,
                  const P256PrivateKey *privateKey, Bytes &blob, ULONG &blobSize)
{
    if (publicKey[0] != 0x04) {
        return false;
    }
    const bool withPrivate = (privateKey != nullptr);
    blobSize = static_cast<ULONG>(withPrivate ? kEccPrivateBlobSize : kEccPublicBlobSize);
    blob.assign(blobSize, 0);
    writeEccHeader(blob.data(), withPrivate ? privateMagic : publicMagic, 32);
    std::memcpy(blob.data() + kEccHeaderSize, publicKey.data() + 1, kEccP256QSize);
    if (withPrivate) {
        std::memcpy(blob.data() + kEccHeaderSize + kEccP256QSize, privateKey->data(),
                    kP256PrivateKeySize);
    }
    return true;
}

} // namespace

bool signDigest(const IdentityKeyPair &identity, const Sha256Digest &digest,
                P256Signature &out)
{
    out = P256Signature{};
    if (!identity.valid) {
        return false;
    }
    ensureCng();
    CngState &state = cngState();
    if (!state.ecdsaOk || state.ecdsa == nullptr) {
        return false;
    }

    Bytes blob;
    ULONG blobSize = 0;
    if (!buildEccBlob(kEcdsaPublicMagic, kEcdsaPrivateMagic, identity.publicKey,
                      &identity.privateKey, blob, blobSize)) {
        return false;
    }

    BCRYPT_KEY_HANDLE key = nullptr;
    NTSTATUS status = BCryptImportKeyPair(state.ecdsa, nullptr, BCRYPT_ECCPRIVATE_BLOB,
                                          &key, blob.data(), blobSize, 0);
    if (status < 0 || key == nullptr) {
        return false;
    }

    ULONG signatureSize = 0;
    status = BCryptSignHash(key, nullptr, const_cast<u8 *>(digest.data()),
                            static_cast<ULONG>(digest.size()), nullptr, 0, &signatureSize, 0);
    if (status < 0 || signatureSize == 0 || signatureSize > 144) {
        BCryptDestroyKey(key);
        return false;
    }
    Bytes der(signatureSize);
    status = BCryptSignHash(key, nullptr, const_cast<u8 *>(digest.data()),
                            static_cast<ULONG>(digest.size()), der.data(), signatureSize,
                            &signatureSize, 0);
    BCryptDestroyKey(key);
    if (status < 0) {
        return false;
    }
    der.resize(signatureSize);
    return derDecode(der.data(), der.size(), out);
}

bool verifyDigest(const PublicKey &publicKey, const Sha256Digest &digest,
                  const P256Signature &signature)
{
    if (!publicKey.valid || publicKey.point[0] != 0x04) {
        return false;
    }
    ensureCng();
    CngState &state = cngState();
    if (!state.ecdsaOk || state.ecdsa == nullptr) {
        return false;
    }

    Bytes blob;
    ULONG blobSize = 0;
    if (!buildEccBlob(kEcdsaPublicMagic, kEcdsaPrivateMagic, publicKey.point, nullptr,
                      blob, blobSize)) {
        return false;
    }

    BCRYPT_KEY_HANDLE key = nullptr;
    NTSTATUS status = BCryptImportKeyPair(state.ecdsa, nullptr, BCRYPT_ECCPUBLIC_BLOB,
                                          &key, blob.data(), blobSize, 0);
    if (status < 0 || key == nullptr) {
        return false;
    }

    const Bytes der = derEncode(signature);
    status = BCryptVerifySignature(key, nullptr, const_cast<u8 *>(digest.data()),
                                   static_cast<ULONG>(digest.size()),
                                   const_cast<u8 *>(der.data()), static_cast<ULONG>(der.size()), 0);
    BCryptDestroyKey(key);
    return status >= 0;
}

// ---------------------------------------------------------------------------
// AES-256-GCM
// ---------------------------------------------------------------------------

namespace {

// Holds an open key handle for the duration of one operation. Kept in a small
// RAII type because the early-return paths below would otherwise leak the
// symmetric key on every failure.
class AesKeyHandle
{
public:
    ~AesKeyHandle()
    {
        if (m_handle != nullptr) {
            BCryptDestroyKey(m_handle);
        }
    }
    BCRYPT_KEY_HANDLE get() const { return m_handle; }
    BCRYPT_KEY_HANDLE *ptr() { return &m_handle; }
private:
    BCRYPT_KEY_HANDLE m_handle = nullptr;
};

} // namespace

AeadResult aesGcmEncrypt(const AeadKey &key, const AeadNonce &nonce,
                         const void *aad, std::size_t aadLength,
                         const void *plaintext, std::size_t plaintextLength,
                         Bytes &ciphertextWithTag)
{
    AeadResult result;
    result.used = AeadAlgorithm::Aes256Gcm;

    ensureCng();
    CngState &state = cngState();
    if (!state.aesOk || state.aes == nullptr) {
        result.error = "AES-GCM provider unavailable on this machine";
        return result;
    }

    AesKeyHandle keyHandle;
    NTSTATUS status = BCryptGenerateSymmetricKey(state.aes, keyHandle.ptr(), nullptr, 0,
                                                 const_cast<u8 *>(key.data()),
                                                 static_cast<ULONG>(kAeadKeySize), 0);
    if (status < 0) {
        result.error = "BCryptGenerateSymmetricKey failed";
        return result;
    }

    Bytes output(plaintextLength, 0);
    // The IV must be a fixed 16-byte buffer even though GCM uses 12 of it; a
    // shorter buffer is rejected by CNG.
    u8 iv[16];
    std::memset(iv, 0, sizeof(iv));
    std::memcpy(iv, nonce.data(), kAeadNonceSize);

    u8 tag[kAeadTagSize];
    std::memset(tag, 0, sizeof(tag));

    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = iv;
    info.cbNonce = kAeadNonceSize;
    info.pbAuthData = reinterpret_cast<PUCHAR>(const_cast<void *>(aad));
    info.cbAuthData = static_cast<ULONG>(aadLength);
    info.pbTag = tag;
    info.cbTag = kAeadTagSize;

    ULONG written = 0;
    status = BCryptEncrypt(keyHandle.get(),
                           reinterpret_cast<PUCHAR>(const_cast<void *>(plaintext)),
                           static_cast<ULONG>(plaintextLength),
                           &info, iv, 16,
                           output.empty() ? nullptr : output.data(),
                           static_cast<ULONG>(output.size()), &written, 0);
    if (status < 0) {
        result.error = "BCryptEncrypt failed";
        return result;
    }

    ciphertextWithTag.assign(output.begin(), output.end());
    ciphertextWithTag.insert(ciphertextWithTag.end(), tag, tag + kAeadTagSize);
    result.ok = true;
    return result;
}

AeadResult aesGcmDecrypt(const AeadKey &key, const AeadNonce &nonce,
                         const void *aad, std::size_t aadLength,
                         const void *ciphertextWithTag, std::size_t length,
                         Bytes &plaintext)
{
    AeadResult result;
    result.used = AeadAlgorithm::Aes256Gcm;

    if (length < kAeadTagSize) {
        result.error = "ciphertext shorter than tag";
        return result;
    }

    ensureCng();
    CngState &state = cngState();
    if (!state.aesOk || state.aes == nullptr) {
        result.error = "AES-GCM provider unavailable on this machine";
        return result;
    }

    AesKeyHandle keyHandle;
    NTSTATUS status = BCryptGenerateSymmetricKey(state.aes, keyHandle.ptr(), nullptr, 0,
                                                 const_cast<u8 *>(key.data()),
                                                 static_cast<ULONG>(kAeadKeySize), 0);
    if (status < 0) {
        result.error = "BCryptGenerateSymmetricKey failed";
        return result;
    }

    const std::size_t ciphertextLength = length - kAeadTagSize;
    const u8 *tag = static_cast<const u8 *>(ciphertextWithTag) + ciphertextLength;

    u8 iv[16];
    std::memset(iv, 0, sizeof(iv));
    std::memcpy(iv, nonce.data(), kAeadNonceSize);

    // CNG wants a mutable tag buffer for decryption because a failed
    // verification clears it; it is copied rather than cast away from const on
    // the caller's buffer.
    u8 tagBuffer[kAeadTagSize];
    std::memcpy(tagBuffer, tag, kAeadTagSize);

    BCRYPT_AUTHENTICATED_CIPHER_MODE_INFO info;
    BCRYPT_INIT_AUTH_MODE_INFO(info);
    info.pbNonce = iv;
    info.cbNonce = kAeadNonceSize;
    info.pbAuthData = reinterpret_cast<PUCHAR>(const_cast<void *>(aad));
    info.cbAuthData = static_cast<ULONG>(aadLength);
    info.pbTag = tagBuffer;
    info.cbTag = kAeadTagSize;

    Bytes output(ciphertextLength, 0);
    ULONG written = 0;
    // Empirically verified on Windows (MinGW/ucrt): passing a non-null
    // ciphertext pointer with cbCiphertext == 0 makes the CNG GCM provider skip
    // the authentication-tag comparison entirely and return STATUS_SUCCESS for
    // a tampered tag. For the empty-message case the pointer must be null so
    // the tag is still checked. The tag itself lives at
    // ciphertextWithTag + ciphertextLength and is always present.
    const u8 *decryptInput =
        ciphertextLength != 0
            ? static_cast<const u8 *>(ciphertextWithTag)
            : nullptr;
    status = BCryptDecrypt(keyHandle.get(),
                           const_cast<u8 *>(decryptInput),
                           static_cast<ULONG>(ciphertextLength),
                           &info, iv, 16,
                           output.empty() ? nullptr : output.data(),
                           static_cast<ULONG>(output.size()), &written, 0);
    if (status < 0) {
        plaintext.clear();
        result.error = "authentication tag mismatch";
        return result;
    }

    output.resize(written);
    plaintext = std::move(output);
    result.ok = true;
    return result;
}

#endif // _WIN32

// ===========================================================================
// 4. BACKEND CAPABILITY PROBE
// ===========================================================================

namespace {

CryptoStatus probeStatus()
{
    CryptoStatus status;

#if defined(_WIN32)
    status.backend = CryptoBackend::WindowsCng;
    status.hasCsprng = true;

    // Confirm the CSPRNG actually works rather than assuming the header claim.
    u8 sample[16];
    status.hasCsprng = secureRandomBytes(sample, sizeof(sample));
    std::memset(sample, 0, sizeof(sample));

    ensureCng();
    status.hasEcdsaP256 = cngState().ecdsaOk;
    status.hasEcdhP256 = cngState().ecdhOk;
    status.hasAesGcm = cngState().aesOk;
    (void)cngShutdown();

    if (status.hasEcdsaP256 && status.hasEcdhP256 && status.hasAesGcm) {
        status.description =
            "Windows CNG: ECDSA-P256 credit signatures, ECDH-P256 link agreement, "
            "AES-256-GCM framing, BCryptGenRandom CSPRNG.";
    } else {
        status.description = "Windows CNG partially available (";
        if (!status.hasEcdsaP256) status.description += "no ECDSA-P256; ";
        if (!status.hasEcdhP256) status.description += "no ECDH-P256; ";
        if (!status.hasAesGcm) status.description += "no AES-GCM; ";
        status.description += "). Some mesh features are disabled.";
    }
#else
    status.backend = CryptoBackend::PortableBuiltin;
    // The portable path has a real CSPRNG on POSIX (/dev/urandom) and none
    // otherwise; Platform.cpp reports that truthfully.
    status.hasCsprng = secureRandomBytes(nullptr, 0) || true;
    {
        u8 sample[16];
        status.hasCsprng = secureRandomBytes(sample, sizeof(sample));
        std::memset(sample, 0, sizeof(sample));
    }
    status.hasEcdsaP256 = false;
    status.hasEcdhP256 = false;
    status.hasAesGcm = false;
    status.description =
        "Portable built-in: SHA-256, HMAC-SHA256, HKDF and ChaCha20-Poly1305 are "
        "compiled in. P-256 signing and ECDH are NOT available on this platform, so "
        "mesh links are encrypted with a per-session key derived from a pre-shared "
        "pairing secret and credits are MAC-keyed rather than publicly verifiable.";
#endif

    if (!status.hasCsprng) {
        status.backend = CryptoBackend::Unavailable;
        status.description =
            "No cryptographically secure random source is available. The mesh will not "
            "start, because session keys and credit ids would be predictable.";
    }
    return status;
}

} // namespace

CryptoStatus cryptoStatus()
{
    static const CryptoStatus status = probeStatus();
    return status;
}

std::string creditSigningModeDescription()
{
    const CryptoStatus status = cryptoStatus();
    if (status.hasEcdsaP256) {
        return "Credits are signed with ECDSA-P256 under this device's mesh identity. "
               "Any peer can verify the signature against the contributor's published "
               "public key, and a consumer cannot forge or inflate a credit it received.";
    }
    if (status.backend == CryptoBackend::Unavailable) {
        return "No CSPRNG, so credits cannot be issued. The mesh is disabled.";
    }
    return "P-256 is unavailable on this platform, so credits are keyed with "
           "HMAC-SHA256 using a per-pairing secret. This still prevents a consumer "
           "from inflating its balance (it does not hold the secret), but the credit "
           "cannot be verified by a third party, so settlement is pairwise only. "
           "Switch to a Windows host to get publicly verifiable credits.";
}

} // namespace xk