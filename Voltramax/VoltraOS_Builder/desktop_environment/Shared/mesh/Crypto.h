// ============================================================================
// Shared/mesh/Crypto.h
// ----------------------------------------------------------------------------
// Cryptographic primitives for Xakteir Mesh.
//
// ALGORITHM CHOICES AND WHY (the honest version - see also THREAT_MODEL.md)
// -----------------------------------------------------------------------
//
// WHAT IS HAND-ROLLED
// -------------------
//   SHA-256          FIPS 180-4. ~150 lines, no state, verified against the
//                    published vectors in this file's selftest. Every benefit
//                    the mesh gets - credit signatures, key derivation,
//                    peer fingerprinting, HMAC - rests on this, so it is the
//                    one primitive that is worth owning and testing.
//   HMAC-SHA256      RFC 2104, verified against RFC 4231 test cases.
//   HKDF-SHA256      RFC 5869 extract-and-expand, verified against RFC 5869.
//   ChaCha20+Poly1305 RFC 8439, verified against RFC 8439 section 2.8.2.
//                    This is the portable AEAD: it is the path a kernel or a
//                    VoltraPlay image without bcrypt uses.
//
// WHAT IS DELEGATED TO THE OPERATING SYSTEM, AND WHY
// --------------------------------------------------
//   ECDSA-P256       Windows CNG (BCrypt). Used for credit signatures.
//   ECDH-P256        Windows CNG (BCrypt). Used for link key agreement.
//   AES-256-GCM      Windows CNG (BCrypt). Preferred AEAD when available.
//   BCryptGenRandom  Windows CNG. The only CSPRNG the mesh will use.
//
//   Delegating these is a deliberate safety decision. Hand-rolled ECC is where
//   subtle, exploitable faults live (bad curve validation, biased nonces,
//   timing-dependent scalar multiplication). The CNG implementations are
//   hardware-accelerated, constantly reviewed, and a real chain of custody
//   exists when a credit-signing bug is suspected. The cost is that on a
//   non-Windows target the ECDSA path is unavailable, and the mesh must then
//   fall back to HMAC-keyed credits with the weaker properties described below.
//   It *reports* which mode it is in rather than silently degrading.
//
//   P-256 is chosen over Ed25519 because it is what the available platform API
//   offers with no hand-rolled curve arithmetic. ~128-bit security is
//   sufficient for a link-local mesh whose valuable asset is a bandwidth
//   allocation, not a nation-state secret.
//
// CREDIT SIGNING: THE THREAT MODEL, PRECISELY
// -------------------------------------------
//   A credit is signed by the *contributor's* long-term identity key, over a
//   canonical byte string that includes: issuer fingerprint, credit id,
//   sequence number, byte count, session id, and a validity window.
//
//   This defends against:
//     - A consumer inflating its own balance. It cannot, because it does not
//       hold the contributor's private key.
//     - Replaying a redeemed credit. The credit id and sequence number are
//       recorded on redemption and a second redemption is rejected.
//     - Swapping a credit onto a different ledger. The issuer fingerprint is
//       inside the signed body.
//
//   This does NOT defend against:
//     - A contributor signing credits for bytes it never forwarded. Nothing
//       prevents a party from lying about itself. The mesh bounds the damage by
//       cross-checking the claim against the *consumer's* independent byte
//       counter at settlement time, and settling only the agreed intersection.
//       It cannot make a lying party tell the truth; it can stop a lying party
//       from being believed about someone else.
//     - A contributor whose identity key has been stolen. There is no CRL and
//       no revocation authority - the network is deliberately serverless.
//       Compromise recovery is by re-pairing, documented in THREAT_MODEL.md.
//     - Traffic analysis by an observer on the link. Credits are signed, not
//       encrypted in this layer; NetCore encrypts the transport.
//     - Collusion between two parties. Two parties can always agree between
//       themselves; no accounting system fixes that.
// ============================================================================
#ifndef XAKTEIR_MESH_CRYPTO_H
#define XAKTEIR_MESH_CRYPTO_H

#include "Platform.h"

#include <array>
#include <string>

namespace xk {

// ----------------------------------------------------------------------------
// Sizes. Named constants rather than literals so the wire format and the
// implementation cannot drift apart silently.
// ----------------------------------------------------------------------------
inline constexpr std::size_t kSha256Size = 32;
inline constexpr std::size_t kHmacSize = 32;
inline constexpr std::size_t kAeadKeySize = 32;
inline constexpr std::size_t kAeadNonceSize = 12;
inline constexpr std::size_t kAeadTagSize = 16;
inline constexpr std::size_t kP256PrivateKeySize = 32;
inline constexpr std::size_t kP256UncompressedPointSize = 65;
inline constexpr std::size_t kP256SignatureSize = 64;      // raw r||s, not DER
inline constexpr std::size_t kP256SharedSecretSize = 32;
inline constexpr std::size_t kIdentityIdSize = 32;         // SHA-256 of public key

using Sha256Digest = std::array<u8, kSha256Size>;
using AeadKey = std::array<u8, kAeadKeySize>;
using AeadNonce = std::array<u8, kAeadNonceSize>;
using AeadTag = std::array<u8, kAeadTagSize>;
using IdentityId = std::array<u8, kIdentityIdSize>;
using P256Signature = std::array<u8, kP256SignatureSize>;
using P256PublicKey = std::array<u8, kP256UncompressedPointSize>;
using P256PrivateKey = std::array<u8, kP256PrivateKeySize>;

// ----------------------------------------------------------------------------
// Which implementation is actually backing each primitive on this machine.
// Reported by the selftest and surfaced in the UI so a user is never told
// "credits are signed with ECDSA" when the machine cannot do that.
// ----------------------------------------------------------------------------
enum class CryptoBackend {
    WindowsCng,     // BCrypt: ECDSA, ECDH, AES-GCM, CSPRNG
    PortableBuiltin,// SHA/HMAC/HKDF/ChaCha20-Poly1305 only
    Unavailable     // no CSPRNG; the mesh refuses to start
};

struct CryptoStatus
{
    CryptoBackend backend = CryptoBackend::Unavailable;
    bool hasCsprng = false;
    bool hasEcdsaP256 = false;   // credit signatures
    bool hasEcdhP256 = false;    // link key agreement
    bool hasAesGcm = false;      // preferred AEAD
    bool hasChaCha20Poly1305 = true; // portable AEAD, always compiled
    std::string description;
};

// Probes the platform once and caches the result.
CryptoStatus cryptoStatus();
// The mode the mesh will actually use for credits, stated in one sentence.
std::string creditSigningModeDescription();

// ----------------------------------------------------------------------------
// SHA-256 (FIPS 180-4)
// ----------------------------------------------------------------------------

class Sha256
{
public:
    Sha256();

    void reset();
    void update(const void *data, std::size_t length);
    void update(const Bytes &data) { update(data.data(), data.size()); }
    void update(const std::string &data) { update(data.data(), data.size()); }
    Sha256Digest finalize();

    static Sha256Digest hash(const void *data, std::size_t length);
    static Sha256Digest hash(const Bytes &data) { return hash(data.data(), data.size()); }
    static Sha256Digest hash(const std::string &data) { return hash(data.data(), data.size()); }

    // Hex form, which is what the UI and the audit log display.
    static std::string hashHex(const std::string &data);

private:
    void processBlock(const u8 *block);

    u32 m_state[8];
    u8 m_buffer[64];
    u64 m_bitLength;
    std::size_t m_bufferLength;
};

// A digest truncated to 16 bytes. Used as a compact node id in log lines; the
// full 32-byte digest is used everywhere a collision actually matters.
std::string shortDigest(const Sha256Digest &digest);

// ----------------------------------------------------------------------------
// HMAC-SHA256 (RFC 2104)
// ----------------------------------------------------------------------------

Sha256Digest hmacSha256(const void *key, std::size_t keyLength,
                        const void *message, std::size_t messageLength);
Sha256Digest hmacSha256(const Bytes &key, const Bytes &message);

// ----------------------------------------------------------------------------
// HKDF-SHA256 (RFC 5869)
// ----------------------------------------------------------------------------

Bytes hkdfSha256(const Bytes &salt, const Bytes &inputKeyMaterial,
                 const Bytes &info, std::size_t outputLength);

// ----------------------------------------------------------------------------
// Constant-time comparison.
//
// Used for every tag and MAC verification. A short-circuiting memcmp over a
// Poly1305 tag or an HMAC lets an attacker recover the expected value one byte
// at a time by measuring timing; on a link-local mesh the attacker is literally
// on the same radio, so the timing window is real.
// ----------------------------------------------------------------------------
bool constantTimeEqual(const void *a, const void *b, std::size_t length);
bool constantTimeEqual(const Bytes &a, const Bytes &b);

// ----------------------------------------------------------------------------
// ChaCha20 (RFC 8439 section 2.4) - exposed for testing and for the nonce
// construction; the mesh itself only uses the AEAD wrapper below.
// ----------------------------------------------------------------------------
void chacha20Xor(const u8 key[32], const u8 nonce[12], u32 counter,
                 const u8 *input, u8 *output, std::size_t length);

// Poly1305 one-time authenticator (RFC 8439 section 2.5).
void poly1305Tag(const u8 key[32], const u8 *message, std::size_t length, u8 tag[16]);

// ----------------------------------------------------------------------------
// AEAD. One interface, two implementations.
//
// The nonce construction is the RFC 8439 recommendation for a per-key packet
// counter: 4 zero bytes || 64-bit little-endian counter. Because the counter is
// strictly monotonic per key and a key is never reused across sessions (keys
// come from a fresh ECDH every handshake), the catastrophic ChaCha20 nonce
// reuse condition - two messages under one key and one nonce - cannot occur.
// This invariant is asserted in the selftest.
// ----------------------------------------------------------------------------
enum class AeadAlgorithm {
    Auto,            // AES-GCM if available, else ChaCha20-Poly1305
    Aes256Gcm,
    ChaCha20Poly1305
};

struct AeadResult
{
    bool ok = false;
    std::string error;
    AeadAlgorithm used = AeadAlgorithm::ChaCha20Poly1305;
};

// Encrypts plaintext into ciphertext||tag.
AeadResult aeadEncrypt(AeadAlgorithm algorithm, const AeadKey &key,
                       const AeadNonce &nonce, const void *aad, std::size_t aadLength,
                       const void *plaintext, std::size_t plaintextLength,
                       Bytes &ciphertextWithTag);

// Decrypts ciphertext||tag into plaintext. Any tag mismatch returns ok=false
// with an empty plaintext - the mesh never delivers unauthenticated bytes.
AeadResult aeadDecrypt(AeadAlgorithm algorithm, const AeadKey &key,
                       const AeadNonce &nonce, const void *aad, std::size_t aadLength,
                       const void *ciphertextWithTag, std::size_t length,
                       Bytes &plaintext);

std::string aeadAlgorithmName(AeadAlgorithm algorithm);

// Builds the RFC 8439 nonce from a packet counter.
AeadNonce aeadNonceFromCounter(u64 counter);

// ----------------------------------------------------------------------------
// P-256 identities: ECDH key agreement and ECDSA signatures.
// ----------------------------------------------------------------------------

// Which implementation backs P-256 on this machine right now.
enum class P256Backend {
    WindowsCng,
    None
};

P256Backend p256Backend();

struct IdentityKeyPair
{
    P256PrivateKey privateKey{};
    P256PublicKey publicKey{};   // uncompressed, 0x04 || X || Y
    bool valid = false;

    // Stable short id shown in the UI: SHA-256 of the uncompressed public key,
    // first 12 bytes, hex. Two peers with the same id are the same key.
    IdentityId fingerprint() const;
    std::string fingerprintHex() const;
};

// A public key is the peer's mesh identity. There is no certificate authority:
// trust is established by pairing (see MeshPeer / DiscoveryService), not by
// delegation from a root.
struct PublicKey
{
    P256PublicKey point{};
    bool valid = false;

    IdentityId fingerprint() const;
    std::string fingerprintHex() const;
};

// Generates an identity. Fails (valid=false) when no backend is available;
// callers must treat that as "mesh disabled", never as "mesh unauthenticated".
//
// There is deliberately no "derive the public key from a raw scalar" helper.
// Recovering Q from d requires a point multiplication, which would mean
// hand-rolling the very curve arithmetic this layer refuses to write. An
// IdentityKeyPair is therefore only ever produced whole by generateIdentity()
// or by an import path that carries Q alongside d.
IdentityKeyPair generateIdentity();

// ECDH. The output is the canonicalised X coordinate of the shared point, 32
// bytes, and must be fed through HKDF before use as a key - which NetCore does.
//
// Takes the whole identity rather than just the scalar because CNG's private
// key blob is `header || X || Y || d`: the public point must accompany the
// scalar or BCryptImportKey rejects it with STATUS_INVALID_PARAMETER. Passing
// only d would force a scalar multiplication to recover Q, which is exactly the
// hand-rolled curve arithmetic this layer exists to avoid.
bool ecdhSharedSecret(const IdentityKeyPair &localIdentity,
                      const P256PublicKey &remotePublic,
                      u8 out[kP256SharedSecretSize]);

// ECDSA signature over a 32-byte message digest. Returns r||s, 64 bytes, with
// both scalars big-endian and left-padded to 32 bytes (raw format, not DER).
// DER is rejected on purpose: parsing variable-length DER from the network is a
// well-known source of bugs, and the wire format only ever carries fixed 64.
bool signDigest(const IdentityKeyPair &identity, const Sha256Digest &digest,
                P256Signature &out);

// Verifies. Returns false for a malformed key, a malformed signature, or a
// wrong signature - the caller does not need to distinguish them, and making
// the distinction visible would be an oracle.
bool verifyDigest(const PublicKey &publicKey, const Sha256Digest &digest,
                  const P256Signature &signature);

// Parses a 65-byte uncompressed point and checks that it is on the curve.
// Rejecting infinity and off-curve points here is what prevents small-subgroup
// attacks against ECDH.
bool parseUncompressedPoint(const u8 *data, std::size_t length, P256PublicKey &out);

// Encodes/decodes for the wire. The mesh only ever carries the uncompressed
// 65-byte form, because compressed points would need a second parse path that
// has no security benefit here and would double the surface.
std::string publicKeyHex(const P256PublicKey &point);
bool publicKeyFromHex(const std::string &hex, P256PublicKey &out);

// ----------------------------------------------------------------------------
// Link session keys, derived from an ECDH exchange.
// ----------------------------------------------------------------------------
struct LinkKeys
{
    AeadKey sendKey{};   // key for frames this side encrypts
    AeadKey recvKey{};   // key for frames this side decrypts
    u64 sendCounter = 1; // strictly monotonic; never reused per key
    u64 recvCounter = 0;
    bool valid = false;
};

// Derives the four keys from a shared secret plus a transcript hash binding the
// handshake (both fingerprints, both ephemeral values, the session id).
// Mixing the transcript in is what stops an active attacker from splicing two
// different handshakes and getting a key both sides accept.
LinkKeys deriveLinkKeys(const u8 *sharedSecret, std::size_t sharedLength,
                        const Bytes &transcript);

// ----------------------------------------------------------------------------
// AES-256-GCM, declared here because it is only reachable through aeadEncrypt
// and aeadDecrypt. Exposed for the selftest, which verifies the ciphertext
// against the NIST GCM test vector to confirm the BCrypt chaining mode is set
// up correctly rather than silently falling back.
// ----------------------------------------------------------------------------
AeadResult aesGcmEncrypt(const AeadKey &key, const AeadNonce &nonce,
                         const void *aad, std::size_t aadLength,
                         const void *plaintext, std::size_t plaintextLength,
                         Bytes &ciphertextWithTag);
AeadResult aesGcmDecrypt(const AeadKey &key, const AeadNonce &nonce,
                         const void *aad, std::size_t aadLength,
                         const void *ciphertextWithTag, std::size_t length,
                         Bytes &plaintext);

// ----------------------------------------------------------------------------
// Nonce and id generators. All go through the CSPRNG; none through a
// deterministic PRNG, because a predictable AEAD nonce is a full break.
// ----------------------------------------------------------------------------

// 12-byte AEAD nonce with a random prefix. Used where there is no packet
// counter (the handshake), so the two sides are not forced to agree on one.
AeadNonce randomAeadNonce();

// 16-byte unique credit id.
std::array<u8, 16> randomCreditId();

// 8-byte session id used to bind a credit to the session that earned it.
std::array<u8, 8> randomSessionId();

// ----------------------------------------------------------------------------
// Replay protection window. Shared by CreditProtocol and MeshRouter.
//
// A sliding bitset rather than a set: the accepted range moves forward, and any
// value below the window floor is rejected as too old. Memory is bounded at
// kWindowBits bits regardless of how much traffic arrives, which is the
// property that makes it safe against a hostile sender.
// ----------------------------------------------------------------------------
class ReplayWindow
{
public:
    static constexpr std::size_t kWindowBits = 8192;

    // Largest accepted jump beyond the highest sequence seen so far. The window
    // itself is fixed size, so a forward jump costs O(kWindowBits / 64) words to
    // slide; the bound exists purely as defence in depth against a peer (or a
    // bug in a peer) reporting an absurd sequence number, which would otherwise
    // desynchronise the window so that live traffic from the honest side falls
    // below the new floor. The value is deliberately generous: a session that
    // legitimately loses a million in-flight messages is already dead, while
    // 1<<40 sequences is decades of any plausible link rate.
    static constexpr u64 kMaxForwardJump = u64(1) << 20;

    explicit ReplayWindow(u64 initialSequence = 0);

    // Returns true and records the sequence when the sequence is inside the
    // window and not yet seen. Returns false when it is a replay, is below the
    // window floor, or is more than kMaxForwardJump ahead of everything seen so
    // far.
    bool observe(u64 sequence);

    // True when the sequence would be accepted right now, without recording it.
    bool wouldAccept(u64 sequence) const;

    u64 windowStart() const { return m_windowStart; }
    u64 highestSeen() const { return m_highest; }
    std::size_t seenCount() const;
    void reset(u64 initialSequence = 0);

    // True when a sequence is a replay because it has already been recorded.
    bool isRecorded(u64 sequence) const;

private:
    void advanceTo(u64 sequence);

    u64 m_highest;
    u64 m_windowStart;
    std::vector<u64> m_bits; // kWindowBits / 64 words
};

// ----------------------------------------------------------------------------
// Canonical serialisation helpers.
//
// Every structure that gets signed is serialised through this exact function
// before hashing. Signing "whatever the struct happens to lay out in memory"
// would break on a compiler change and would make the signature unverifiable by
// a second implementation, which is unacceptable for a protocol documented to be
// portable to a kernel.
// ----------------------------------------------------------------------------
class CanonicalWriter
{
public:
    void u8v(u8 v) { m_writer.u8v(v); }
    void u16v(u16 v) { m_writer.u16v(v); }
    void u32v(u32 v) { m_writer.u32v(v); }
    void u64v(u64 v) { m_writer.u64v(v); }
    void i64v(i64 v) { m_writer.i64v(v); }
    void fixed(const void *data, std::size_t length) { m_writer.raw(data, length); }
    void string(const std::string &value)
    {
        // Length-prefixed with a u32 so the length can never be confused with
        // the content, unlike a NUL-terminated form where a signature over an
        // embedded NUL would be ambiguous.
        m_writer.u32v(static_cast<u32>(value.size()));
        m_writer.raw(value.data(), value.size());
    }

    const Bytes &bytes() const { return m_writer.bytes(); }
    Bytes take() { return m_writer.take(); }
    Sha256Digest digest() const { return Sha256::hash(m_writer.bytes()); }

private:
    ByteWriter m_writer;
};

} // namespace xk

#endif // XAKTEIR_MESH_CRYPTO_H