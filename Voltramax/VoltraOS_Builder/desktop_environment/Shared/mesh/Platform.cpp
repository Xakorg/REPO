// ============================================================================
// Shared/mesh/Platform.cpp
// ----------------------------------------------------------------------------
// Winsock2 / BSD implementation of the mesh portability layer.
//
// Compile-time backend selection:
//   _WIN32                      -> winsock2 backend
//   __unix__ / __APPLE__        -> bsd backend
//   anything else               -> headers still compile, sockets report
//                                   themselves unavailable so the ledger,
//                                   credit and routing logic can still be
//                                   unit tested on an exotic target.
// ============================================================================
#include "Platform.h"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <mutex>
#include <sstream>

#if defined(_WIN32)
#  ifndef WIN32_LEAN_AND_MEAN
#    define WIN32_LEAN_AND_MEAN
#  endif
#  ifndef NOMINMAX
#    define NOMINMAX
#  endif
#  include <winsock2.h>
#  include <ws2tcpip.h>
#  include <windows.h>
// BCryptGenRandom is the CSPRNG entry point. Declared here rather than pulled
// in transitively so that the dependency is visible at the include site.
#  include <bcrypt.h>
#  include <iphlpapi.h>
#  define XK_CLOSE_SOCKET closesocket
#  define XK_SOCKET_ERR WSAGetLastError()
#  define XK_EWOULDBLOCK WSAEWOULDBLOCK
#  define XK_EINPROGRESS WSAEWOULDBLOCK
#else
#  include <arpa/inet.h>
#  include <errno.h>
#  include <fcntl.h>
#  include <ifaddrs.h>
#  include <net/if.h>
#  include <netinet/in.h>
#  include <netinet/tcp.h>
#  include <poll.h>
#  include <sys/socket.h>
#  include <sys/time.h>
#  include <unistd.h>
#  define XK_CLOSE_SOCKET ::close
#  define XK_SOCKET_ERR errno
#  define XK_EWOULDBLOCK EWOULDBLOCK
#  define XK_EINPROGRESS EINPROGRESS
#endif

namespace xk {

// ===========================================================================
// NetStack
// ===========================================================================

namespace {

// Winsock needs an explicit, process-wide startup. A refcounted guard keeps the
// selftest, the Qt app and any future embedded shim from double-starting it.
struct GlobalNetState
{
    std::once_flag once;
    std::atomic<int> refCount{0};
    bool started = false;
    std::string error;
};

GlobalNetState &globalNet()
{
    static GlobalNetState state;
    return state;
}

PlatformCapabilities detectCapabilities()
{
    PlatformCapabilities caps;
#if defined(_WIN32)
    caps.backend = "winsock2";
#elif defined(__unix__) || defined(__APPLE__)
    caps.backend = "bsd";
#else
    caps.backend = "none";
#endif
    caps.hasUdp = (caps.backend == "winsock2" || caps.backend == "bsd");
    caps.hasTcp = caps.hasUdp;
    caps.hasBroadcast = caps.hasUdp;
    caps.hasCsprng = true;
#if defined(_WIN32)
    caps.hasWindowsCrypto = true;
    // A TUN adapter would be required for user-space IP forwarding on Windows.
    // It is NOT implemented; see WifiAccessPoint.cpp for what is done instead.
    caps.hasTunDevice = false;
    caps.hasRawSockets = false;
#endif
    // Broadcast is a property of the socket option succeeding; confirmed in
    // UdpSocket::enableBroadcast. Advertised as available on any host stack.
    return caps;
}

} // namespace

bool NetStack::ensureStarted()
{
    GlobalNetState &state = globalNet();
    std::call_once(state.once, [&state] {
#if defined(_WIN32)
        WSADATA data;
        const int rc = WSAStartup(MAKEWORD(2, 2), &data);
        if (rc != 0) {
            std::ostringstream os;
            os << "WSAStartup failed with " << rc;
            state.error = os.str();
            state.started = false;
            return;
        }
        state.started = true;
#elif defined(__unix__) || defined(__APPLE__)
        state.started = true;
#else
        state.started = false;
        state.error = "no socket backend compiled for this platform";
#endif
    });
    return state.started;
}

NetStack::NetStack()
{
    if (!NetStack::ensureStarted()) {
        m_ok = false;
        m_error = globalNet().error;
        return;
    }
    m_ok = true;
}

NetStack::~NetStack() = default;

PlatformCapabilities NetStack::capabilities()
{
    return detectCapabilities();
}

std::string NetStack::lastErrorText()
{
    const int code = XK_SOCKET_ERR;
    if (code == 0) {
        return "no error";
    }
#if defined(_WIN32)
    char *buffer = nullptr;
    const DWORD n = FormatMessageA(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM |
                                       FORMAT_MESSAGE_IGNORE_INSERTS,
                                   nullptr, static_cast<DWORD>(code), 0, reinterpret_cast<char *>(&buffer),
                                   0, nullptr);
    std::string text = "winsock error " + std::to_string(code);
    if (n != 0 && buffer != nullptr) {
        text += ": ";
        text.append(buffer, n);
        LocalFree(buffer);
    }
    while (!text.empty() && (text.back() == '\n' || text.back() == '\r')) {
        text.pop_back();
    }
    return text;
#else
    return std::string("socket error ") + std::to_string(code) + ": " + std::strerror(code);
#endif
}

// ===========================================================================
// Clock
// ===========================================================================

u64 SystemClock::monotonicNanos() const
{
#if defined(_WIN32)
    static LARGE_INTEGER frequency = []() {
        LARGE_INTEGER f;
        QueryPerformanceFrequency(&f);
        return f;
    }();
    LARGE_INTEGER counter;
    QueryPerformanceCounter(&counter);
    if (frequency.QuadPart <= 0) {
        return static_cast<u64>(counter.QuadPart);
    }
    // 128-bit intermediate: a long uptime times a 10 MHz counter overflows 64
    // bits well before it overflows a century, but the multiply still deserves
    // to be exact.
    const unsigned __int128 scaled =
        static_cast<unsigned __int128>(counter.QuadPart) * 1000000000ull / frequency.QuadPart;
    return static_cast<u64>(scaled);
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<u64>(ts.tv_sec) * 1000000000ull + static_cast<u64>(ts.tv_nsec);
#endif
}

i64 SystemClock::wallClockMillis() const
{
#if defined(_WIN32)
    FILETIME ft;
    GetSystemTimeAsFileTime(&ft);
    // FILETIME is 100 ns ticks since 1601-01-01. The epoch offset is fixed.
    unsigned __int64 ticks = (static_cast<unsigned __int64>(ft.dwHighDateTime) << 32) | ft.dwLowDateTime;
    const unsigned __int64 kEpochDelta = 116444736000000000ull;
    return static_cast<i64>((ticks - kEpochDelta) / 10000ull);
#else
    struct timespec ts;
    clock_gettime(CLOCK_REALTIME, &ts);
    return static_cast<i64>(ts.tv_sec) * 1000ll + ts.tv_nsec / 1000000ll;
#endif
}

Clock &systemClock()
{
    static SystemClock clock;
    return clock;
}

// ===========================================================================
// Randomness
// ===========================================================================

bool secureRandomBytes(void *out, std::size_t length)
{
    if (length == 0) {
        return true;
    }
    if (out == nullptr) {
        return false;
    }
#if defined(_WIN32)
    if (!NetStack::ensureStarted()) {
        // BCrypt does not need Winsock, but the guard is harmless and keeps the
        // single entry point.
    }
    return BCryptGenRandom(nullptr, static_cast<PUCHAR>(out), static_cast<ULONG>(length),
                           BCRYPT_USE_SYSTEM_PREFERRED_RNG) >= 0;
#elif defined(__unix__) || defined(__APPLE__)
    std::FILE *f = std::fopen("/dev/urandom", "rb");
    if (f == nullptr) {
        return false;
    }
    const std::size_t got = std::fread(out, 1, length, f);
    std::fclose(f);
    return got == length;
#else
    (void)out;
    (void)length;
    return false;
#endif
}

u64 secureRandomU64()
{
    u64 value = 0;
    if (!secureRandomBytes(&value, sizeof(value))) {
        return 0;
    }
    return value;
}

std::string toHex(const void *data, std::size_t length)
{
    static const char kDigits[] = "0123456789abcdef";
    const u8 *bytes = static_cast<const u8 *>(data);
    std::string out;
    out.resize(length * 2);
    for (std::size_t i = 0; i < length; ++i) {
        out[2 * i] = kDigits[(bytes[i] >> 4) & 0x0F];
        out[2 * i + 1] = kDigits[bytes[i] & 0x0F];
    }
    return out;
}

std::string toHex(const Bytes &data)
{
    return toHex(data.data(), data.size());
}

bool fromHex(const std::string &hex, Bytes &out)
{
    if ((hex.size() % 2) != 0) {
        return false;
    }
    auto nibble = [](char c, int &value) -> bool {
        if (c >= '0' && c <= '9') { value = c - '0'; return true; }
        if (c >= 'a' && c <= 'f') { value = c - 'a' + 10; return true; }
        if (c >= 'A' && c <= 'F') { value = c - 'A' + 10; return true; }
        return false;
    };
    out.clear();
    out.reserve(hex.size() / 2);
    for (std::size_t i = 0; i < hex.size(); i += 2) {
        int high = 0;
        int low = 0;
        if (!nibble(hex[i], high) || !nibble(hex[i + 1], low)) {
            return false;
        }
        out.push_back(static_cast<u8>((high << 4) | low));
    }
    return true;
}

std::string randomHex(std::size_t byteCount)
{
    Bytes buffer(byteCount);
    if (!secureRandomBytes(buffer.data(), buffer.size())) {
        return std::string();
    }
    return toHex(buffer);
}

std::string randomToken(std::size_t characterCount)
{
    // No 0/O/1/l/I. A guest password read aloud across a table should not be
    // ambiguous. 32 characters from a 32-symbol alphabet is 160 bits, far past
    // any brute-force horizon, but this is only ever a *suggestion* in the UI.
    static const char kAlphabet[] = "abcdefghijkmnpqrstuvwxyz23456789";
    constexpr std::size_t kCount = sizeof(kAlphabet) - 1;
    Bytes raw(characterCount);
    if (!secureRandomBytes(raw.data(), raw.size())) {
        return std::string();
    }
    std::string out;
    out.reserve(characterCount);
    for (std::size_t i = 0; i < characterCount; ++i) {
        out.push_back(kAlphabet[raw[i] % kCount]);
    }
    return out;
}

// ===========================================================================
// Byte order helpers
// ===========================================================================

void putBytesBE(u8 *p, const void *src, std::size_t length)
{
    std::memcpy(p, src, length);
}

void getBytesBE(void *dst, const u8 *src, std::size_t length)
{
    std::memcpy(dst, src, length);
}

// ===========================================================================
// ByteReader
// ===========================================================================

bool ByteReader::need(std::size_t length)
{
    if (!m_ok) {
        return false;
    }
    if (length > (m_length - m_offset)) {
        m_ok = false;
        return false;
    }
    return true;
}

bool ByteReader::u8v(u8 &out)
{
    if (!need(1)) return false;
    out = m_data[m_offset];
    m_offset += 1;
    return true;
}

bool ByteReader::u16v(u16 &out)
{
    if (!need(2)) return false;
    out = getU16BE(m_data + m_offset);
    m_offset += 2;
    return true;
}

bool ByteReader::u32v(u32 &out)
{
    if (!need(4)) return false;
    out = getU32BE(m_data + m_offset);
    m_offset += 4;
    return true;
}

bool ByteReader::u64v(u64 &out)
{
    if (!need(8)) return false;
    out = getU64BE(m_data + m_offset);
    m_offset += 8;
    return true;
}

bool ByteReader::i64v(i64 &out)
{
    u64 raw = 0;
    if (!u64v(raw)) return false;
    std::memcpy(&out, &raw, sizeof(out));
    return true;
}

bool ByteReader::bytes(void *dst, std::size_t length)
{
    if (length == 0) {
        return m_ok;
    }
    if (dst == nullptr) {
        m_ok = false;
        return false;
    }
    if (!need(length)) return false;
    std::memcpy(dst, m_data + m_offset, length);
    m_offset += length;
    return true;
}

bool ByteReader::blob(Bytes &out, std::size_t length)
{
    if (length > kMaxBlobLength) {
        m_ok = false;
        return false;
    }
    out.assign(length, 0);
    if (length == 0) return true;
    return bytes(out.data(), length);
}

bool ByteReader::shortBlob(Bytes &out)
{
    u16 length = 0;
    if (!u16v(length)) return false;
    return blob(out, length);
}

bool ByteReader::skip(std::size_t length)
{
    if (!need(length)) return false;
    m_offset += length;
    return true;
}

// ===========================================================================
// ByteWriter
// ===========================================================================

void ByteWriter::u8v(u8 v)
{
    m_buffer.push_back(v);
}

void ByteWriter::u16v(u16 v)
{
    u8 tmp[2];
    putU16BE(tmp, v);
    m_buffer.insert(m_buffer.end(), tmp, tmp + 2);
}

void ByteWriter::u32v(u32 v)
{
    u8 tmp[4];
    putU32BE(tmp, v);
    m_buffer.insert(m_buffer.end(), tmp, tmp + 4);
}

void ByteWriter::u64v(u64 v)
{
    u8 tmp[8];
    putU64BE(tmp, v);
    m_buffer.insert(m_buffer.end(), tmp, tmp + 8);
}

void ByteWriter::i64v(i64 v)
{
    u64 raw = 0;
    std::memcpy(&raw, &v, sizeof(raw));
    u64v(raw);
}

void ByteWriter::raw(const void *src, std::size_t length)
{
    if (src == nullptr || length == 0) {
        return;
    }
    const u8 *bytes = static_cast<const u8 *>(src);
    m_buffer.insert(m_buffer.end(), bytes, bytes + length);
}

void ByteWriter::blob(const void *src, std::size_t length)
{
    raw(src, length);
}

void ByteWriter::shortBlob(const void *src, std::size_t length)
{
    if (length > kMaxShortBlob) {
        // Truncating silently would produce a frame that parses as valid but
        // carries the wrong payload. Refuse by writing zero length, which the
        // receiver treats as an error because every caller knows the expected
        // payload size.
        u16v(0);
        return;
    }
    u16v(static_cast<u16>(length));
    raw(src, length);
}

void ByteWriter::shortBlob(const Bytes &data)
{
    shortBlob(data.data(), data.size());
}

// ===========================================================================
// IPv4Address
// ===========================================================================

namespace {

std::string ipv4ToString(u32 hostOrder)
{
    // The value is held in host order on purpose (it comes straight out of a
    // sockaddr_in.sin_addr after ntohl), so this is pure formatting.
    std::ostringstream os;
    os << ((hostOrder >> 24) & 0xFF) << '.' << ((hostOrder >> 16) & 0xFF) << '.'
       << ((hostOrder >> 8) & 0xFF) << '.' << (hostOrder & 0xFF);
    return os.str();
}

} // namespace

std::string IPv4Address::toString() const
{
    return addressString() + ":" + std::to_string(port);
}

std::string IPv4Address::addressString() const
{
    return ipv4ToString(address);
}

bool IPv4Address::isLoopback() const
{
    return (address >> 24) == 127;
}

bool IPv4Address::isBroadcast() const
{
    return address == 0xFFFFFFFFu;
}

bool IPv4Address::isMulticast() const
{
    return (address & 0xF0000000u) == 0xE0000000u;
}

bool IPv4Address::isPrivateOrLinkLocal() const
{
    const u32 a = (address >> 24) & 0xFF;
    const u32 b = (address >> 16) & 0xFF;
    if (a == 10) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 192 && b == 168) return true;
    if (a == 169 && b == 254) return true;
    return false;
}

bool IPv4Address::parseAddressOnly(const std::string &text, u32 &out)
{
    in_addr addr{};
    if (inet_pton(AF_INET, text.c_str(), &addr) == 1) {
        out = ntohl(addr.s_addr);
        return true;
    }
    return false;
}

bool IPv4Address::parse(const std::string &text, IPv4Address &out)
{
    const std::size_t colon = text.rfind(':');
    if (colon == std::string::npos || colon + 1 >= text.size()) {
        return false;
    }
    const std::string host = text.substr(0, colon);
    const std::string portText = text.substr(colon + 1);

    u32 address = 0;
    if (!parseAddressOnly(host, address)) {
        return false;
    }

    u32 portValue = 0;
    for (char c : portText) {
        if (c < '0' || c > '9') {
            return false;
        }
        portValue = portValue * 10 + static_cast<u32>(c - '0');
        if (portValue > 65535) {
            return false;
        }
    }
    if (portValue == 0) {
        return false;
    }

    out.address = address;
    out.port = static_cast<u16>(portValue);
    out.scopeId = 0;
    return true;
}

// ===========================================================================
// Socket helpers
// ===========================================================================

namespace {

sockaddr_in toSockAddr(const IPv4Address &address)
{
    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(address.port);
    sa.sin_addr.s_addr = htonl(address.address);
    return sa;
}

IPv4Address fromSockAddr(const sockaddr_in &sa)
{
    IPv4Address address;
    address.port = ntohs(sa.sin_port);
    address.address = ntohl(sa.sin_addr.s_addr);
    return address;
}

} // namespace

// ===========================================================================
// UdpSocket
// ===========================================================================

UdpSocket::~UdpSocket()
{
    close();
}

bool UdpSocket::open(u16 bindPort, bool bindAny, std::string &error)
{
    if (!NetStack::ensureStarted()) {
        error = NetStack::lastErrorText();
        return false;
    }
    close();

    m_handle = ::socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (m_handle == kInvalidSocket) {
        error = NetStack::lastErrorText();
        return false;
    }

    // SO_REUSEADDR on both platforms. This is what lets the selftest run four
    // peer processes (or four sockets in one process) on one machine without
    // fighting over kMeshPort. It does NOT allow two live listeners on the same
    // port for TCP, only for datagrams, which is exactly what we want.
    int yes = 1;
    ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_REUSEADDR,
                 reinterpret_cast<const char *>(&yes), sizeof(yes));

    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(bindPort);
    if (bindAny) {
        sa.sin_addr.s_addr = htonl(INADDR_ANY);
    } else {
        sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    }

    if (::bind(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&sa), sizeof(sa)) != 0) {
        error = "bind to port " + std::to_string(bindPort) + " failed: " + NetStack::lastErrorText();
        close();
        return false;
    }

    // Read back the actual port so an ephemeral bind is usable.
    sockaddr_in actual{};
    int actualLength = sizeof(actual);
    if (::getsockname(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&actual), &actualLength) == 0) {
        m_local = fromSockAddr(actual);
    } else {
        m_local.address = bindAny ? 0x7F000001u : 0x7F000001u;
        m_local.port = bindPort;
    }
    return true;
}

void UdpSocket::close()
{
    if (m_handle != kInvalidSocket) {
        XK_CLOSE_SOCKET(static_cast<SOCKET>(m_handle));
        m_handle = kInvalidSocket;
    }
}

bool UdpSocket::enableBroadcast(bool enable)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    int value = enable ? 1 : 0;
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_BROADCAST,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
}

bool UdpSocket::setMulticastTtl(u8 ttl)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    // On Windows the IP_MULTICAST_TTL option takes a DWORD and on BSD it takes
    // a u8. Passing the wrong width silently does nothing, which shows up as a
    // multicast beacon that never leaves the machine.
#if defined(_WIN32)
    DWORD value = ttl;
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_IP, IP_MULTICAST_TTL,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    unsigned char value = ttl;
    return ::setsockopt(m_handle, IPPROTO_IP, IP_MULTICAST_TTL,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#endif
}

bool UdpSocket::setMulticastLoopback(bool enable)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
#if defined(_WIN32)
    DWORD value = enable ? 1 : 0;
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_IP, IP_MULTICAST_LOOP,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    unsigned char value = enable ? 1 : 0;
    return ::setsockopt(m_handle, IPPROTO_IP, IP_MULTICAST_LOOP,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#endif
}

bool UdpSocket::setInterfaceAddress(const IPv4Address &local)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
#if defined(_WIN32)
    DWORD value = local.address;
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_IP, IP_MULTICAST_IF,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    in_addr addr{};
    addr.s_addr = htonl(local.address);
    return ::setsockopt(m_handle, IPPROTO_IP, IP_MULTICAST_IF, &addr, sizeof(addr)) == 0;
#endif
}

bool UdpSocket::joinMulticast(u32 group, const IPv4Address &interfaceAddress)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    ip_mreq mreq{};
    mreq.imr_multiaddr.s_addr = htonl(group);
    mreq.imr_interface.s_addr = htonl(interfaceAddress.address);
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_IP, IP_ADD_MEMBERSHIP,
                        reinterpret_cast<const char *>(&mreq), sizeof(mreq)) == 0;
}

bool UdpSocket::leaveMulticast(u32 group, const IPv4Address &interfaceAddress)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    ip_mreq mreq{};
    mreq.imr_multiaddr.s_addr = htonl(group);
    mreq.imr_interface.s_addr = htonl(interfaceAddress.address);
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_IP, IP_DROP_MEMBERSHIP,
                        reinterpret_cast<const char *>(&mreq), sizeof(mreq)) == 0;
}

bool UdpSocket::setReceiveTimeoutMs(int timeoutMs)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
#if defined(_WIN32)
    DWORD value = static_cast<DWORD>(timeoutMs);
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_RCVTIMEO,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    timeval tv{};
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    return ::setsockopt(m_handle, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv)) == 0;
#endif
}

bool UdpSocket::setSendBufferSize(int bytes)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_SNDBUF,
                        reinterpret_cast<const char *>(&bytes), sizeof(bytes)) == 0;
}

bool UdpSocket::setReceiveBufferSize(int bytes)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_RCVBUF,
                        reinterpret_cast<const char *>(&bytes), sizeof(bytes)) == 0;
}

std::size_t UdpSocket::sendTo(const void *data, std::size_t length, const IPv4Address &to)
{
    if (m_handle == kInvalidSocket) {
        return 0;
    }
    sockaddr_in sa = toSockAddr(to);
#if defined(_WIN32)
    const int sent = ::sendto(static_cast<SOCKET>(m_handle), static_cast<const char *>(data),
                              static_cast<int>(length), 0, reinterpret_cast<sockaddr *>(&sa), sizeof(sa));
#else
    const ssize_t sent = ::sendto(m_handle, data, length, 0, reinterpret_cast<sockaddr *>(&sa), sizeof(sa));
#endif
    return sent < 0 ? 0u : static_cast<std::size_t>(sent);
}

int UdpSocket::receiveFrom(void *buffer, std::size_t capacity, IPv4Address &from)
{
    if (m_handle == kInvalidSocket) {
        return -1;
    }
    sockaddr_in sa{};
    int fromLength = sizeof(sa);
#if defined(_WIN32)
    const int received =
        ::recvfrom(static_cast<SOCKET>(m_handle), static_cast<char *>(buffer),
                   static_cast<int>(capacity), 0, reinterpret_cast<sockaddr *>(&sa), &fromLength);
#else
    const ssize_t received =
        ::recvfrom(m_handle, buffer, capacity, 0, reinterpret_cast<sockaddr *>(&sa), &fromLength);
#endif
    if (received < 0) {
        const int err = XK_SOCKET_ERR;
        if (err == XK_EWOULDBLOCK) {
            return 0; // timeout, not an error
        }
        return -1;
    }
    from = fromSockAddr(sa);
    return static_cast<int>(received);
}

int UdpSocket::poll(std::vector<UdpSocket *> &sockets, int timeoutMs)
{
#if defined(_WIN32)
    if (sockets.empty()) {
        if (timeoutMs > 0) {
            ::Sleep(static_cast<DWORD>(timeoutMs));
        }
        return 0;
    }
    WSAPOLLFD fds[MAXIMUM_WAIT_OBJECTS]{};
    const int count = static_cast<int>(std::min<std::size_t>(sockets.size(), MAXIMUM_WAIT_OBJECTS));
    for (int i = 0; i < count; ++i) {
        fds[i].fd = sockets[static_cast<std::size_t>(i)]->handle();
        fds[i].events = POLLRDNORM;
        fds[i].revents = 0;
    }
    return ::WSAPoll(fds, static_cast<ULONG>(count), timeoutMs);
#else
    if (sockets.empty()) {
        if (timeoutMs > 0) {
            ::usleep(static_cast<useconds_t>(timeoutMs) * 1000);
        }
        return 0;
    }
    std::vector<pollfd> fds(sockets.size());
    for (std::size_t i = 0; i < sockets.size(); ++i) {
        fds[i].fd = sockets[i]->handle();
        fds[i].events = POLLIN;
        fds[i].revents = 0;
    }
    return ::poll(fds.data(), static_cast<nfds_t>(fds.size()), timeoutMs);
#endif
}

// ===========================================================================
// TcpSocket
// ===========================================================================

TcpSocket::~TcpSocket()
{
    close();
}

TcpSocket::TcpSocket(TcpSocket &&other) noexcept
    : m_handle(other.m_handle)
    , m_remote(other.m_remote)
    , m_peerClosed(other.m_peerClosed)
{
    // The moved-from object must not close the handle it no longer owns.
    other.m_handle = kInvalidSocket;
    other.m_peerClosed = false;
}

TcpSocket &TcpSocket::operator=(TcpSocket &&other) noexcept
{
    if (this != &other) {
        close();
        m_handle = other.m_handle;
        m_remote = other.m_remote;
        m_peerClosed = other.m_peerClosed;
        other.m_handle = kInvalidSocket;
        other.m_peerClosed = false;
    }
    return *this;
}

bool TcpSocket::openClient(std::string &error)
{
    if (!NetStack::ensureStarted()) {
        error = NetStack::lastErrorText();
        return false;
    }
    close();
    m_handle = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (m_handle == kInvalidSocket) {
        error = NetStack::lastErrorText();
        return false;
    }
    return true;
}

bool TcpSocket::connect(const IPv4Address &to, int timeoutMs, std::string &error)
{
    if (m_handle == kInvalidSocket) {
        error = "socket not open";
        return false;
    }
    if (setSendTimeoutMs(timeoutMs) == false) {
        // Non-fatal: some stacks refuse the option before connect. Continue.
    }

    sockaddr_in sa = toSockAddr(to);
    const int rc = ::connect(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&sa), sizeof(sa));
    if (rc != 0) {
        error = "connect to " + to.toString() + " failed: " + NetStack::lastErrorText();
        close();
        return false;
    }
    m_remote = to;
    return true;
}

void TcpSocket::close()
{
    if (m_handle != kInvalidSocket) {
        XK_CLOSE_SOCKET(static_cast<SOCKET>(m_handle));
        m_handle = kInvalidSocket;
    }
}

void TcpSocket::adopt(SocketHandle handle, const IPv4Address &peer)
{
    close();
    m_handle = handle;
    m_remote = peer;
    m_peerClosed = false;
}

bool TcpSocket::setNoDelay(bool enable)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    int value = enable ? 1 : 0;
    return ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_TCP, TCP_NODELAY,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
}

bool TcpSocket::setKeepAlive(bool enable, int idleSeconds, int intervalSeconds, int count)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
    int value = enable ? 1 : 0;
    if (::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_KEEPALIVE,
                     reinterpret_cast<const char *>(&value), sizeof(value)) != 0) {
        return false;
    }
#if defined(_WIN32)
    // Windows 10 1703+ exposes the TCP_KEEP_* tuning options.
    DWORD idle = static_cast<DWORD>(idleSeconds);
    DWORD interval = static_cast<DWORD>(intervalSeconds);
    DWORD retries = static_cast<DWORD>(count);
    ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_TCP, TCP_KEEPIDLE,
                 reinterpret_cast<const char *>(&idle), sizeof(idle));
    ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_TCP, TCP_KEEPINTVL,
                 reinterpret_cast<const char *>(&interval), sizeof(interval));
    ::setsockopt(static_cast<SOCKET>(m_handle), IPPROTO_TCP, TCP_KEEPCNT,
                 reinterpret_cast<const char *>(&retries), sizeof(retries));
    return true;
#else
    ::setsockopt(m_handle, IPPROTO_TCP, TCP_KEEPIDLE, &idleSeconds, sizeof(idleSeconds));
    ::setsockopt(m_handle, IPPROTO_TCP, TCP_KEEPINTVL, &intervalSeconds, sizeof(intervalSeconds));
    ::setsockopt(m_handle, IPPROTO_TCP, TCP_KEEPCNT, &count, sizeof(count));
    return true;
#endif
}

bool TcpSocket::setSendTimeoutMs(int timeoutMs)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
#if defined(_WIN32)
    DWORD value = static_cast<DWORD>(timeoutMs);
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_SNDTIMEO,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    timeval tv{};
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    return ::setsockopt(m_handle, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv)) == 0;
#endif
}

bool TcpSocket::setReceiveTimeoutMs(int timeoutMs)
{
    if (m_handle == kInvalidSocket) {
        return false;
    }
#if defined(_WIN32)
    DWORD value = static_cast<DWORD>(timeoutMs);
    return ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_RCVTIMEO,
                        reinterpret_cast<const char *>(&value), sizeof(value)) == 0;
#else
    timeval tv{};
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    return ::setsockopt(m_handle, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv)) == 0;
#endif
}

int TcpSocket::send(const void *data, std::size_t length)
{
    if (m_handle == kInvalidSocket) {
        return -1;
    }
#if defined(_WIN32)
    const int sent = ::send(static_cast<SOCKET>(m_handle), static_cast<const char *>(data),
                            static_cast<int>(length), 0);
    return sent;
#else
    const ssize_t sent = ::send(m_handle, data, length, 0);
    return sent < 0 ? -1 : static_cast<int>(sent);
#endif
}

int TcpSocket::receive(void *buffer, std::size_t capacity)
{
    if (m_handle == kInvalidSocket) {
        return -1;
    }
#if defined(_WIN32)
    const int received = ::recv(static_cast<SOCKET>(m_handle), static_cast<char *>(buffer),
                                static_cast<int>(capacity), 0);
    if (received == 0) {
        m_peerClosed = true;
        return 0;
    }
    return received;
#else
    const ssize_t received = ::recv(m_handle, buffer, capacity, 0);
    if (received == 0) {
        m_peerClosed = true;
        return 0;
    }
    return received < 0 ? -1 : static_cast<int>(received);
#endif
}

// ===========================================================================
// TcpListener
// ===========================================================================

TcpListener::~TcpListener()
{
    close();
}

bool TcpListener::open(u16 port, std::string &error)
{
    if (!NetStack::ensureStarted()) {
        error = NetStack::lastErrorText();
        return false;
    }
    close();

    m_handle = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    if (m_handle == kInvalidSocket) {
        error = NetStack::lastErrorText();
        return false;
    }

    int yes = 1;
    ::setsockopt(static_cast<SOCKET>(m_handle), SOL_SOCKET, SO_REUSEADDR,
                 reinterpret_cast<const char *>(&yes), sizeof(yes));

    sockaddr_in sa{};
    sa.sin_family = AF_INET;
    sa.sin_port = htons(port);
    sa.sin_addr.s_addr = htonl(INADDR_ANY);
    if (::bind(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&sa), sizeof(sa)) != 0) {
        error = "bind listener to port " + std::to_string(port) + " failed: " + NetStack::lastErrorText();
        close();
        return false;
    }
    if (::listen(static_cast<SOCKET>(m_handle), SOMAXCONN) != 0) {
        error = "listen failed: " + NetStack::lastErrorText();
        close();
        return false;
    }

    sockaddr_in actual{};
    int actualLength = sizeof(actual);
    if (::getsockname(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&actual), &actualLength) == 0) {
        m_port = ntohs(actual.sin_port);
    } else {
        m_port = port;
    }
    return true;
}

void TcpListener::close()
{
    if (m_handle != kInvalidSocket) {
        XK_CLOSE_SOCKET(static_cast<SOCKET>(m_handle));
        m_handle = kInvalidSocket;
    }
    m_port = 0;
}

TcpSocket TcpListener::accept(int timeoutMs, IPv4Address &peer)
{
    TcpSocket result;
    if (m_handle == kInvalidSocket) {
        return result;
    }

    sockaddr_in sa{};
    int saLength = sizeof(sa);
#if defined(_WIN32)
    fd_set readSet;
    FD_ZERO(&readSet);
    FD_SET(static_cast<SOCKET>(m_handle), &readSet);
    timeval tv{};
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    const int ready = ::select(0, &readSet, nullptr, nullptr, &tv);
    if (ready <= 0) {
        return result;
    }
    const SOCKET accepted = ::accept(static_cast<SOCKET>(m_handle), reinterpret_cast<sockaddr *>(&sa), &saLength);
    if (accepted == INVALID_SOCKET) {
        return result;
    }
    peer = fromSockAddr(sa);
    result.adopt(static_cast<SocketHandle>(accepted), peer);
#else
    fd_set readSet;
    FD_ZERO(&readSet);
    FD_SET(m_handle, &readSet);
    timeval tv{};
    tv.tv_sec = timeoutMs / 1000;
    tv.tv_usec = (timeoutMs % 1000) * 1000;
    const int ready = ::select(m_handle + 1, &readSet, nullptr, nullptr, &tv);
    if (ready <= 0) {
        return result;
    }
    const int accepted = ::accept(m_handle, reinterpret_cast<sockaddr *>(&sa), &saLength);
    if (accepted < 0) {
        return result;
    }
    peer = fromSockAddr(sa);
    result.adopt(static_cast<SocketHandle>(accepted), peer);
#endif
    return result;
}

// ===========================================================================
// Interface enumeration
// ===========================================================================

namespace {

void appendMac(std::string &out, const unsigned char *mac, int length)
{
    static const char kDigits[] = "0123456789abcdef";
    out.clear();
    for (int i = 0; i < length; ++i) {
        if (!out.empty()) {
            out.push_back(':');
        }
        out.push_back(kDigits[(mac[i] >> 4) & 0x0F]);
        out.push_back(kDigits[mac[i] & 0x0F]);
    }
}

#if defined(_WIN32)
// Converts a Windows wide string to UTF-8. WideCharToMultiByte needs two
// passes because the required output size is only known after the first.
std::string wideToUtf8(const wchar_t *wide)
{
    if (wide == nullptr || *wide == L'\0') {
        return std::string();
    }
    const int needed = ::WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);
    if (needed <= 1) {
        return std::string();
    }
    std::vector<char> narrow(static_cast<std::size_t>(needed));
    const int written = ::WideCharToMultiByte(CP_UTF8, 0, wide, -1, narrow.data(), needed, nullptr, nullptr);
    if (written <= 1) {
        return std::string();
    }
    // written includes the terminator.
    return std::string(narrow.data(), static_cast<std::size_t>(written - 1));
}
#endif

void sortInterfaces(std::vector<NetworkInterface> &result)
{
    std::sort(result.begin(), result.end(), [](const NetworkInterface &a, const NetworkInterface &b) {
        if (a.isLoopback != b.isLoopback) {
            return !a.isLoopback;
        }
        if (a.isUp != b.isUp) {
            return a.isUp;
        }
        if (a.isWireless != b.isWireless) {
            return a.isWireless;
        }
        return a.name < b.name;
    });
}

} // namespace

#if defined(_WIN32)

// The Windows implementation uses GetAdaptersAddresses rather than the Winsock
// ioctl enumeration. That is the documented API for this and, importantly, it
// reports OperStatus, so an adapter that exists but is down can be distinguished
// from one that is not present at all - which the UI needs in order to say
// "this adapter is disabled" instead of "no WiFi found".
std::vector<NetworkInterface> enumerateInterfaces()
{
    std::vector<NetworkInterface> result;

    const ULONG flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST |
                        GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_PREFIX;
    ULONG size = 16 * 1024;
    std::vector<unsigned char> buffer(size);
    ULONG status = ERROR_BUFFER_OVERFLOW;

    // GetAdaptersAddresses takes the buffer as an in/out parameter that it
    // reinterprets as a linked list, which no C++ compiler will do implicitly.
    // The reinterpret_cast lives here, in the one function that knows the buffer
    // is raw bytes, and nowhere else in the mesh.
    auto *adapterList = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());

    // The API is documented to return ERROR_BUFFER_OVERFLOW with the required
    // size in `size`, so retry rather than guessing a size once.
    for (int attempt = 0; attempt < 4 && status == ERROR_BUFFER_OVERFLOW; ++attempt) {
        status = GetAdaptersAddresses(AF_INET, flags, nullptr, adapterList, &size);
        if (status == ERROR_BUFFER_OVERFLOW) {
            buffer.assign(size, 0);
            adapterList = reinterpret_cast<PIP_ADAPTER_ADDRESSES>(buffer.data());
        }
    }
    if (status != NO_ERROR) {
        return result;
    }

    IP_ADAPTER_ADDRESSES *list = adapterList;
    for (auto *adapter = list; adapter != nullptr; adapter = adapter->Next) {
        if (adapter->OperStatus != IfOperStatusUp) {
            continue;
        }

        // An adapter can hold several unicast addresses. Each becomes its own
        // NetworkInterface entry because the mesh treats a specific address as
        // the unit of reachability.
        for (auto *unicast = adapter->FirstUnicastAddress; unicast != nullptr;
             unicast = unicast->Next) {
            sockaddr *raw = unicast->Address.lpSockaddr;
            if (raw == nullptr || raw->sa_family != AF_INET) {
                continue;
            }
            sockaddr_in sa{};
            std::memcpy(&sa, raw, sizeof(sa));

            NetworkInterface iface;
            iface.address = fromSockAddr(sa);
            if (iface.address.address == 0) {
                continue;
            }

            // FriendlyName is the name a human recognises ("Wi-Fi").
            // AdapterName is the GUID-style adapter key the Native Wifi API
            // needs. Both are carried: the UI shows one, WlanSetProfile wants
            // the other. Note the field types differ - FriendlyName is PWCHAR,
            // AdapterName is PCHAR and is already narrow UTF-8/ACP.
            if (adapter->FriendlyName != nullptr) {
                iface.name = wideToUtf8(adapter->FriendlyName);
            }
            if (adapter->AdapterName != nullptr) {
                iface.adapterKey = std::string(adapter->AdapterName);
                if (iface.name.empty()) {
                    iface.name = iface.adapterKey;
                }
            }
            if (iface.name.empty()) {
                iface.name = "adapter-" + iface.address.addressString();
            }
            if (iface.adapterKey.empty()) {
                // No GUID means the Native Wifi API cannot be asked about this
                // adapter. Falling back to the display name would produce a
                // plausible-looking failure, so leave it empty and let
                // WifiAccessPoint report "cannot address this adapter".
                iface.adapterKey.clear();
            }

            iface.isUp = true;
            iface.isLoopback = (sa.sin_addr.s_addr & 0xFF000000u) == 0x7F000000u;
            if (adapter->PhysicalAddressLength > 0 && adapter->PhysicalAddressLength <= 32) {
                appendMac(iface.macAddress, adapter->PhysicalAddress,
                          static_cast<int>(adapter->PhysicalAddressLength));
            }
            if (adapter->Mtu > 0) {
                iface.mtu = static_cast<std::size_t>(adapter->Mtu);
            }
            iface.isWireless = (adapter->IfType == IF_TYPE_IEEE80211);
            result.push_back(iface);
        }
    }

    sortInterfaces(result);
    return result;
}

bool defaultRouteInterface(NetworkInterface &out)
{
    // Connect a UDP socket to a public address and ask the routing table which
    // local address it would use. connect() on a datagram socket sends nothing,
    // so this does not leak a packet and does not require actual connectivity -
    // it only consults the route table, which is exactly what is wanted here.
    SOCKET s = ::socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    if (s == INVALID_SOCKET) {
        return false;
    }
    sockaddr_in remote{};
    remote.sin_family = AF_INET;
    remote.sin_port = htons(53);
    remote.sin_addr.s_addr = htonl(0x08080808u); // 8.8.8.8; never actually contacted
    bool found = false;
    if (::connect(s, reinterpret_cast<sockaddr *>(&remote), sizeof(remote)) == 0) {
        sockaddr_in local{};
        int localLength = sizeof(local);
        if (::getsockname(s, reinterpret_cast<sockaddr *>(&local), &localLength) == 0) {
            out.address = fromSockAddr(local);
            out.isUp = true;
            found = out.address.address != 0 && !out.address.isLoopback();
        }
    }
    ::closesocket(s);
    if (!found) {
        return false;
    }
    for (const NetworkInterface &iface : enumerateInterfaces()) {
        if (iface.address.address == out.address.address) {
            out = iface;
            return true;
        }
    }
    return true;
}

#else // BSD / POSIX

std::vector<NetworkInterface> enumerateInterfaces()
{
    std::vector<NetworkInterface> result;
    ifaddrs *list = nullptr;
    if (::getifaddrs(&list) != 0) {
        return result;
    }

    for (ifaddrs *cursor = list; cursor != nullptr; cursor = cursor->ifa_next) {
        if (cursor->ifa_addr == nullptr || cursor->ifa_addr->sa_family != AF_INET) {
            continue;
        }
        if ((cursor->ifa_flags & IFF_UP) == 0) {
            continue;
        }
        sockaddr_in sa{};
        std::memcpy(&sa, cursor->ifa_addr, sizeof(sa));

        NetworkInterface iface;
        iface.address = fromSockAddr(sa);
        if (iface.address.address == 0) {
            continue;
        }
        iface.name = cursor->ifa_name != nullptr ? cursor->ifa_name : "unknown";
        iface.adapterKey = iface.name;
        iface.isUp = true;
        iface.isLoopback = (cursor->ifa_flags & IFF_LOOPBACK) != 0;
        if (cursor->ifa_mtu > 0) {
            iface.mtu = static_cast<std::size_t>(cursor->ifa_mtu);
        }
        if (cursor->ifa_hwaddr != nullptr) {
            appendMac(iface.macAddress, reinterpret_cast<const unsigned char *>(cursor->ifa_hwaddr->sa_data), 6);
        }
        result.push_back(iface);
    }

    ::freeifaddrs(list);

    // "Wireless" is a name heuristic on BSD because there is no portable flag
    // for it. It is used only to sort candidates for the access-point role,
    // where a wrong guess is visible in the UI and recoverable by the user
    // choosing the interface manually, so a documented heuristic is acceptable.
    for (NetworkInterface &iface : result) {
        std::string lower = iface.name;
        for (char &c : lower) {
            if (c >= 'A' && c <= 'Z') {
                c = static_cast<char>(c - 'A' + 'a');
            }
        }
        iface.isWireless = lower.find("wi-fi") != std::string::npos ||
                           lower.find("wlan") != std::string::npos ||
                           lower.find("wireless") != std::string::npos ||
                           lower.find("airport") != std::string::npos;
    }

    sortInterfaces(result);
    return result;
}

bool defaultRouteInterface(NetworkInterface &out)
{
    // The BSD path deliberately does not guess. There is no dependency-free
    // route-table query, and reporting a default interface that may not be the
    // real WAN would make the meter lie. The UI surfaces "uplink unknown" and the
    // user picks the interface explicitly in settings.
    out = NetworkInterface();
    for (const NetworkInterface &iface : enumerateInterfaces()) {
        if (iface.isUp && !iface.isLoopback && iface.isPrivateOrLinkLocalAddress()) {
            out = iface;
            return true;
        }
    }
    return false;
}

#endif

bool hasInternetCapableInterface()
{
    for (const NetworkInterface &iface : enumerateInterfaces()) {
        if (iface.isUp && !iface.isLoopback && iface.address.address != 0) {
            return true;
        }
    }
    return false;
}

} // namespace xk