// ============================================================================
// Shared/mesh/Platform.h
// ----------------------------------------------------------------------------
// The Xakteir Mesh portability layer.
//
// WHY THIS FILE EXISTS
// --------------------
// The mesh core (ledger, credits, routing, store-and-forward, transport) is
// written in plain C++20 with **no Qt dependency whatsoever**. That is not
// stylistic vanity, it is a hard requirement of the product:
//
//   1. The desktop_environment CMake target does NOT link Qt6::Network. It
//      links only Core, Gui, Qml, Quick, WebEngineQuick, WebSockets. A mesh
//      built on QUdpSocket/QTcpSocket would simply not compile or link today.
//   2. The same code has to run inside voltra_kernel/ (see voltra_kernel/src/
//      net.c for the existing raw-socket stack) and inside a VoltraPlay handheld
//      image. Neither has the Qt event loop.
//
// So everything the mesh needs from the operating system is funnelled through
// this header: sockets, clocks, randomness, byte order, and interface
// enumeration. Two backends are implemented - Winsock2 and BSD sockets - and a
// third (a "loopback only" stub) is selected automatically when a platform is
// unknown so the ledger and credit logic still compile and run for tests.
//
// The mesh core also does not use std::thread for its own concurrency. Single
// threaded core + a platform-driven poll() loop is portable to a kernel event
// loop and keeps every data structure lock-free by construction. See NetCore.h.
//
// NETWORKING ASSUMPTIONS, STATED HONESTLY
// ----------------------------------------
//   * The mesh is a LINK-LOCAL network. There is no server, no relay, no cloud
//     round trip in the data path. Peers are found by UDP broadcast/multicast
//     on the local segment.
//   * There is no NAT traversal. NetCore binds to a local port and accepts
//     inbound from the same subnet. A mesh peer behind a home router is not
//     reachable, and pretending otherwise would be a lie. WifiAccessPoint
//     handles the common real case by putting the host on the same L2 segment.
//   * There is no global uniqueness guarantee for the default mesh port. Two
//     independently started meshes on one host will bind port 37910; SO_REUSEADDR
//     plus the explicit instance id in the HELLO frame resolves that.
// ============================================================================
#ifndef XAKTEIR_MESH_PLATFORM_H
#define XAKTEIR_MESH_PLATFORM_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace xk {

// ----------------------------------------------------------------------------
// Fixed-width types. The mesh wire format uses these names explicitly so that
// the kernel port does not have to reason about std::int64_t availability.
// ----------------------------------------------------------------------------
using u8 = std::uint8_t;
using u16 = std::uint16_t;
using u32 = std::uint32_t;
using u64 = std::uint64_t;
using i8 = std::int8_t;
using i16 = std::int16_t;
using i32 = std::int32_t;
using i64 = std::int64_t;

// A raw socket handle. Winsock uses an unsigned SOCKET; POSIX uses int. Both
// fit in an intptr_t. kInvalidSocket is the portable "closed" sentinel.
using SocketHandle = std::intptr_t;
inline constexpr SocketHandle kInvalidSocket = static_cast<SocketHandle>(-1);

using Bytes = std::vector<u8>;

// ----------------------------------------------------------------------------
// Platform capabilities. Reported honestly so the UI never claims a feature
// the running machine cannot actually deliver.
// ----------------------------------------------------------------------------
struct PlatformCapabilities
{
    bool hasUdp = false;
    bool hasTcp = false;
    bool hasBroadcast = false;
    bool hasRawSockets = false;      // elevated privilege; rarely available
    bool hasTunDevice = false;       // not implemented on Windows, see WifiAccessPoint
    bool hasCsprng = false;
    bool hasWindowsCrypto = false;   // BCrypt: ECDSA-P256 / ECDH-P256 / AES-GCM
    std::string backend;             // "winsock2" | "bsd" | "none"
};

// ----------------------------------------------------------------------------
// Winsock / BSD initialisation.
//
// Winsock requires WSAStartup before any other call and WSACleanup after.
// Doing this with a reference-counted RAII object means the selftest, the desktop
// app and a hypothetical kernel shim all get it right by construction.
// ----------------------------------------------------------------------------
class NetStack
{
public:
    NetStack();
    ~NetStack();

    NetStack(const NetStack &) = delete;
    NetStack &operator=(const NetStack &) = delete;

    bool ok() const { return m_ok; }
    std::string lastError() const { return m_error; }

    // Safe to call repeatedly; only the first call has an effect.
    static bool ensureStarted();
    static PlatformCapabilities capabilities();
    static std::string lastErrorText();

private:
    bool m_ok = false;
    std::string m_error;
};

// ----------------------------------------------------------------------------
// Clock. Every accounting decision in the ledger is time based, so the clock
// is injected rather than read from a global: the selftest drives a synthetic
// clock and therefore tests decay and quota windows deterministically instead
// of sleeping.
// ----------------------------------------------------------------------------
class Clock
{
public:
    virtual ~Clock() = default;

    // Monotonic. Never goes backwards, unaffected by NTP or the user changing
    // the system clock. Used for every rate, timeout and TTL.
    virtual u64 monotonicNanos() const = 0;

    // Wall clock milliseconds since the Unix epoch. Used only for credit
    // expiry display and for binding a credit to a session window. Never used
    // for rate limiting, because it can jump.
    virtual i64 wallClockMillis() const = 0;

    double monotonicSeconds() const { return static_cast<double>(monotonicNanos()) / 1e9; }
    i64 monotonicMillis() const { return static_cast<i64>(monotonicNanos() / 1000000ull); }
};

// The real system clock, backed by QueryPerformanceCounter on Windows and
// clock_gettime(CLOCK_MONOTONIC) elsewhere.
class SystemClock final : public Clock
{
public:
    u64 monotonicNanos() const override;
    i64 wallClockMillis() const override;
};

// A clock the test harness drives by hand. Time only moves when the harness
// says so, which is what makes decay and quota tests reproducible.
class ManualClock final : public Clock
{
public:
    explicit ManualClock(u64 startNanos = 0, i64 startWallMillis = 1700000000000LL)
        : m_nanos(startNanos), m_wall(startWallMillis) {}

    u64 monotonicNanos() const override { return m_nanos; }
    i64 wallClockMillis() const override { return m_wall; }

    void advanceNanos(u64 delta) { m_nanos += delta; m_wall += static_cast<i64>(delta / 1000000ull); }
    void advanceMillis(i64 delta) { m_nanos += static_cast<u64>(delta) * 1000000ull; m_wall += delta; }
    void advanceSeconds(double seconds)
    {
        m_nanos += static_cast<u64>(seconds * 1e9);
        m_wall += static_cast<i64>(seconds * 1000.0);
    }

private:
    u64 m_nanos;
    i64 m_wall;
};

// The process-wide real clock. Cheap to call; no locking.
Clock &systemClock();

// ----------------------------------------------------------------------------
// Cryptographically secure randomness.
// ----------------------------------------------------------------------------
// Fails loudly. The mesh never substitutes a weak PRNG for this: a mesh whose
// nonces or session keys came from std::rand would be trivially breakable, so
// every caller must handle a false return.
bool secureRandomBytes(void *out, std::size_t length);

// A random u64 for instance ids and nonces. Returns 0 on failure, which callers
// must treat as an error rather than a legitimate value.
u64 secureRandomU64();

// A random 32-byte session identifier, hex encoded (64 characters).
std::string randomHex(std::size_t byteCount);

// A printable random string drawn from an unambiguous alphabet. Used for the
// generated guest WiFi password suggestion. Not a substitute for a
// user-chosen password; the UI labels it as a suggestion only.
std::string randomToken(std::size_t characterCount);

// ----------------------------------------------------------------------------
// Byte order. The wire format is big-endian (network order) everywhere,
// including inside the AES-GCM and ChaCha20 payloads, so that a future big-endian
// handheld does not silently mis-parse. These helpers never reinterpret_cast a
// buffer; they go through memcpy so there is no alignment or strict-aliasing
// hazard.
// ----------------------------------------------------------------------------
inline void putU16BE(u8 *p, u16 v)
{
    p[0] = static_cast<u8>(v >> 8);
    p[1] = static_cast<u8>(v & 0xFF);
}

inline void putU32BE(u8 *p, u32 v)
{
    p[0] = static_cast<u8>(v >> 24);
    p[1] = static_cast<u8>((v >> 16) & 0xFF);
    p[2] = static_cast<u8>((v >> 8) & 0xFF);
    p[3] = static_cast<u8>(v & 0xFF);
}

inline void putU64BE(u8 *p, u64 v)
{
    for (int i = 0; i < 8; ++i) {
        p[i] = static_cast<u8>((v >> (56 - 8 * i)) & 0xFF);
    }
}

inline u16 getU16BE(const u8 *p)
{
    return static_cast<u16>((static_cast<u16>(p[0]) << 8) | static_cast<u16>(p[1]));
}

inline u32 getU32BE(const u8 *p)
{
    return (static_cast<u32>(p[0]) << 24) | (static_cast<u32>(p[1]) << 16) |
           (static_cast<u32>(p[2]) << 8) | static_cast<u32>(p[3]);
}

inline u64 getU64BE(const u8 *p)
{
    u64 v = 0;
    for (int i = 0; i < 8; ++i) {
        v = (v << 8) | static_cast<u64>(p[i]);
    }
    return v;
}

void putBytesBE(u8 *p, const void *src, std::size_t length);
void getBytesBE(void *dst, const u8 *src, std::size_t length);

// Hex helpers, used by the audit trail so an operator can read a nonce or a
// signature off the screen and match it against a packet capture.
std::string toHex(const void *data, std::size_t length);
std::string toHex(const Bytes &data);
bool fromHex(const std::string &hex, Bytes &out);

// A cursor that reads big-endian fields out of a frame and refuses to run off
// the end. Every parser in the mesh uses this, so a truncated or hostile frame
// produces a clean false rather than an out-of-bounds read.
class ByteReader
{
public:
    ByteReader(const u8 *data, std::size_t length) : m_data(data), m_length(length) {}
    explicit ByteReader(const Bytes &data) : m_data(data.data()), m_length(data.size()) {}

    bool ok() const { return m_ok; }
    std::size_t offset() const { return m_offset; }
    std::size_t remaining() const { return m_ok ? (m_length - m_offset) : 0; }

    bool u8v(u8 &out);
    bool u16v(u16 &out);
    bool u32v(u32 &out);
    bool u64v(u64 &out);
    bool i64v(i64 &out);
    bool bytes(void *dst, std::size_t length);
    bool blob(Bytes &out, std::size_t length);
    // Length-prefixed: one u16 length followed by that many bytes.
    bool shortBlob(Bytes &out);
    bool skip(std::size_t length);

    // A guard against a hostile allocation request. A frame claiming a
    // 4 GiB length prefix must not turn into a 4 GiB resize.
    static constexpr std::size_t kMaxBlobLength = 1u << 20;

private:
    bool need(std::size_t length);

    const u8 *m_data;
    std::size_t m_length;
    std::size_t m_offset = 0;
    bool m_ok = true;
};

// The inverse. Length prefixes are u16 so a frame never exceeds 65535 bytes,
// which is what lets the whole protocol ride on a 1500 byte MTU without IP
// fragmentation for every control message.
class ByteWriter
{
public:
    ByteWriter() = default;

    void u8v(u8 v);
    void u16v(u16 v);
    void u32v(u32 v);
    void u64v(u64 v);
    void i64v(i64 v);
    void raw(const void *src, std::size_t length);
    void blob(const void *src, std::size_t length);
    void shortBlob(const void *src, std::size_t length);
    void shortBlob(const Bytes &data);

    std::size_t size() const { return m_buffer.size(); }
    const Bytes &bytes() const { return m_buffer; }
    Bytes take() { return std::move(m_buffer); }
    void clear() { m_buffer.clear(); }

    static constexpr std::size_t kMaxShortBlob = 0xFFFF;

private:
    Bytes m_buffer;
};

// ----------------------------------------------------------------------------
// Address type. IPv4 only, deliberately.
//
// A link-local mesh with multicast discovery, an AP and a Bluetooth PAN is
// already a large surface. IPv6 would add an address-format dimension that
// nothing in the product actually needs, and half-remembered link-local
// address generation is a reliable source of silent interop bugs. Where IPv6
// matters later it will be added as an explicit sockaddr family on this type,
// not as a parallel code path through every function.
// ----------------------------------------------------------------------------
struct IPv4Address
{
    u32 address = 0;        // host byte order, dotted-quad on output
    u16 port = 0;
    u8 scopeId = 0;         // interface index for link-local IPv6 / multicast

    bool valid() const { return port != 0; }
    bool operator==(const IPv4Address &other) const
    {
        return address == other.address && port == other.port;
    }
    bool operator!=(const IPv4Address &other) const { return !(*this == other); }
    bool operator<(const IPv4Address &other) const
    {
        if (address != other.address) return address < other.address;
        return port < other.port;
    }

    std::string toString() const;          // "192.168.4.1:37910"
    std::string addressString() const;     // "192.168.4.1"
    bool isLoopback() const;
    bool isBroadcast() const;
    bool isMulticast() const;
    bool isPrivateOrLinkLocal() const;

    static bool parse(const std::string &text, IPv4Address &out);
    static bool parseAddressOnly(const std::string &text, u32 &out);
};

// The mesh's well-known port. Not IANA-registered; it is a local-link port only.
inline constexpr u16 kMeshPort = 37910;

// The multicast group used for peer beacons on private mode.
inline constexpr u32 kMeshMulticastGroup = 0xEFA0ABCDu; // 239.160.171.205

// ----------------------------------------------------------------------------
// UDP socket. Discovery, beacons, credit exchange and the multi-hop control
// plane all ride on this. No TLS, no DTLS: the control plane is authenticated
// and encrypted per message by CreditProtocol/Crypto, which is a better fit for
// a connectionless mesh than trying to make DTLS work over a link that is
// already inside one WPA2 network.
// ----------------------------------------------------------------------------
class UdpSocket
{
public:
    UdpSocket() = default;
    ~UdpSocket();

    UdpSocket(const UdpSocket &) = delete;
    UdpSocket &operator=(const UdpSocket &) = delete;

    // bindPort == 0 asks the OS for an ephemeral port. bindAny lets several
    // peers on one machine share one port for the selftest.
    bool open(u16 bindPort, bool bindAny, std::string &error);
    void close();

    bool isOpen() const { return m_handle != kInvalidSocket; }
    SocketHandle handle() const { return m_handle; }

    bool enableBroadcast(bool enable);
    bool setMulticastTtl(u8 ttl);
    bool setMulticastLoopback(bool enable);
    bool joinMulticast(u32 group, const IPv4Address &interfaceAddress);
    bool leaveMulticast(u32 group, const IPv4Address &interfaceAddress);
    bool setReceiveTimeoutMs(int timeoutMs);
    bool setSendBufferSize(int bytes);
    bool setReceiveBufferSize(int bytes);
    // IP_MULTICAST_TTL on Windows also controls whether a packet leaves the host.
    bool setInterfaceAddress(const IPv4Address &local);

    std::size_t sendTo(const void *data, std::size_t length, const IPv4Address &to);

    // Returns the number of bytes received, 0 on timeout, -1 on error.
    // `from` and `fromLength` are populated on success.
    int receiveFrom(void *buffer, std::size_t capacity, IPv4Address &from);

    IPv4Address localAddress() const { return m_local; }
    u16 localPort() const { return m_local.port; }

    // For poll() based loops. Winsock exposes WSAPoll, BSD exposes poll; this
    // hides the difference.
    static int poll(std::vector<UdpSocket *> &sockets, int timeoutMs);

    static std::string errorText(int errorCode);

private:
    SocketHandle m_handle = kInvalidSocket;
    IPv4Address m_local;
};

// ----------------------------------------------------------------------------
// TCP socket, used for the actual data path (bulk transfer). TCP is chosen over
// QUIC deliberately: QUIC needs its own congestion control and its own loss
// recovery, and the mesh needs the WAN link's congestion control to stay with
// the OS so that mesh traffic does not overrun the user's real connection.
// ----------------------------------------------------------------------------
// Movable but not copyable: ownership of the OS socket handle is unique, and
// TcpListener::accept() has to be able to hand one back by value.
class TcpSocket
{
public:
    TcpSocket() = default;
    ~TcpSocket();

    TcpSocket(TcpSocket &&other) noexcept;
    TcpSocket &operator=(TcpSocket &&other) noexcept;

    TcpSocket(const TcpSocket &) = delete;
    TcpSocket &operator=(const TcpSocket &) = delete;

    bool openClient(std::string &error);
    bool connect(const IPv4Address &to, int timeoutMs, std::string &error);
    void close();
    bool isOpen() const { return m_handle != kInvalidSocket; }
    SocketHandle handle() const { return m_handle; }

    bool setNoDelay(bool enable);
    bool setKeepAlive(bool enable, int idleSeconds, int intervalSeconds, int count);
    bool setSendTimeoutMs(int timeoutMs);
    bool setReceiveTimeoutMs(int timeoutMs);

    // Return >0 bytes sent, 0 on clean close, -1 on error.
    int send(const void *data, std::size_t length);
    int receive(void *buffer, std::size_t capacity);

    // True when the peer performed an orderly shutdown.
    bool peerClosed() const { return m_peerClosed; }

    IPv4Address remoteAddress() const { return m_remote; }

    // Adopt a socket accepted by TcpListener.
    void adopt(SocketHandle handle, const IPv4Address &peer);

private:
    SocketHandle m_handle = kInvalidSocket;
    IPv4Address m_remote;
    bool m_peerClosed = false;
};

class TcpListener
{
public:
    TcpListener() = default;
    ~TcpListener();

    TcpListener(const TcpListener &) = delete;
    TcpListener &operator=(const TcpListener &) = delete;

    bool open(u16 port, std::string &error);
    void close();
    bool isOpen() const { return m_handle != kInvalidSocket; }

    // Returns a TcpSocket by move, or an unopened one on timeout/error.
    TcpSocket accept(int timeoutMs, IPv4Address &peer);

    u16 port() const { return m_port; }

private:
    SocketHandle m_handle = kInvalidSocket;
    u16 m_port = 0;
};

// ----------------------------------------------------------------------------
// Interface enumeration. The AP code needs to know which adapters exist and
// which of them is the WAN uplink, and DiscoveryService needs the interface
// list to know where to send a beacon.
// ----------------------------------------------------------------------------
struct NetworkInterface
{
    std::string name;          // "Wi-Fi", "Ethernet 2"
    std::string adapterKey;    // Windows adapter GUID, or the BSD ifname.
                               // WifiAccessPoint needs this, not the display
                               // name: WlanSetProfile wants an interface GUID.
    IPv4Address address;
    std::string macAddress;    // "aa:bb:cc:dd:ee:ff", lower case, colon separated
    bool isUp = false;
    bool isLoopback = false;
    bool isWireless = false;   // IF_TYPE_IEEE80211 on Windows, name heuristic on BSD
    std::size_t mtu = 1500;

    bool isPrivateOrLinkLocalAddress() const { return address.isPrivateOrLinkLocal(); }
};

// Returns the interfaces that currently have a usable IPv4 address.
std::vector<NetworkInterface> enumerateInterfaces();

// The interface the OS would use to reach the internet, i.e. the default route
// interface. This is the WAN side the mesh must meter. Returns false when the
// machine is offline, which the UI reports as "no uplink" rather than inventing
// a number.
bool defaultRouteInterface(NetworkInterface &out);

// True when at least one interface is up and has a non-loopback IPv4 address.
bool hasInternetCapableInterface();

} // namespace xk

#endif // XAKTEIR_MESH_PLATFORM_H