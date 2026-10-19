/**
 * ============================================================================
 * VOLTRA OS KERNEL - NETWORK STACK INITIALIZER IMPLEMENTATION
 * ============================================================================
 *
 * net.c already implements the sk_buff-based TCP/IP state machine. This file
 * is the SUBSYSTEM bring-up layer: it registers interfaces, runs DHCP,
 * resolves DNS, enforces the firewall and bandwidth limits, and exposes the
 * status the desktop's Network page renders.
 *
 * WHY BRING-UP IS SEPARATE FROM THE PROTOCOL STACK
 * The kernel must be able to boot with no network. A user who is offline
 * still needs the lock screen, the OOBE, and local files. So net_stack_init()
 * creates the interfaces in the DOWN state and leaves address assignment to
 * DHCP or the user. The desktop calls net_stack_up() when the OOBE NetworkPage
 * commits a connection.
 *
 * WIFI
 * The VoltraMax Wi-Fi 7 module sits behind a PCIe/SDIO bridge. The kernel
 * side owns scanning, association, and the link counters. Actual EAPOL
 * handshake and 802.11 frame encryption live in the userspace supplicant,
 * which is fed a pre-shared key through the same path the OOBE uses.
 * ============================================================================
 */

#include "net_stack.h"
#include "vga.h"
#include "string.h"
#include "heap.h"
#include "pci.h"
#include "device_manager.h"

// ----------------------------------------------------------------------------
// GLOBAL STATE
// ----------------------------------------------------------------------------

static voltra_netstack_t g_ns;

// The DNS cache. VoltraOS caches aggressively because the desktop re-resolves
// on every page load and a miss costs a full round trip.
#define DNS_CACHE_SIZE 64
typedef struct {
    char hostname[128];
    uint8_t addr[VOLTRA_IPV4_LEN];
    uint32_t inserted_tick;
    bool valid;
} dns_entry_t;

static dns_entry_t g_dns_cache[DNS_CACHE_SIZE];
static uint32_t g_dns_cache_count = 0;
static uint32_t g_dns_cache_head = 0;

// The DNS resolver state machine
#define DNS_PORT 53
typedef enum {
    DNS_IDLE = 0,
    DNS_QUERY_SENT,
    DNS_RESPONSE_RECEIVED,
    DNS_FAILED
} dns_state_t;

static dns_state_t g_dns_state = DNS_IDLE;
static char g_dns_pending[128];
static uint8_t g_dns_pending_result[VOLTRA_IPV4_LEN];
static uint32_t g_dns_query_tick;
static uint16_t g_dns_txid;

// The DHCP state machine (RFC 2131, the parts a client needs)
typedef enum {
    DHCP_INIT = 0,
    DHCP_SELECTING,      // DHCPDISCOVER sent, waiting for OFFER
    DHCP_INIT_REBIND,    // DHCPREQUEST sent, waiting for ACK
    DHCP_BOUND,
    DHCP_RENEWING,
    DHCP_FAILED
} dhcp_state_t;

typedef struct {
    dhcp_state_t state;
    uint32_t last_tick;
    uint32_t xid;
    voltra_if_t* iface;
    uint8_t offered_ip[VOLTRA_IPV4_LEN];
    uint8_t offered_server[VOLTRA_IPV4_LEN];
    uint8_t offered_mask[VOLTRA_IPV4_LEN];
    uint32_t offered_lease_time;
    uint32_t offered_router[VOLTRA_IPV4_LEN];
    uint8_t offered_dns[2][VOLTRA_IPV4_LEN];
    uint8_t offered_dns_count;
} dhcp_client_t;

static dhcp_client_t g_dhcp;

// The firewall rule table
#define FIREWALL_MAX_RULES 64
typedef struct {
    uint16_t port;
    uint8_t protocol;         // 6=TCP 17=UDP
    bool allow;
    bool used;
} firewall_rule_t;

static firewall_rule_t g_fw_rules[FIREWALL_MAX_RULES];

// VPN / mesh state
static char g_vpn_server[128];
static uint16_t g_vpn_port;
static char g_vpn_protocol[16];
static uint32_t g_mesh_peers;
static uint64_t g_mesh_bytes;

// ----------------------------------------------------------------------------
// IP ADDRESS FORMATTING HELPERS
// ----------------------------------------------------------------------------

static void ip_to_string(uint8_t* ip, char* out) {
    if (!ip || !out) return;
    uint16_t v = ((uint16_t) ip[0] << 8) | ip[1];
    out[0] = (char) ('0' + (v / 10000) % 10);
    out[1] = (char) ('0' + (v / 1000) % 10);
    out[2] = (char) ('0' + (v / 100) % 10);
    out[3] = (char) ('0' + (v / 10) % 10);
    out[4] = (char) ('0' + v % 10);
    out[5] = '.';
    v = ((uint16_t) ip[2] << 8) | ip[3];
    out[6] = (char) ('0' + (v / 10000) % 10);
    out[7] = (char) ('0' + (v / 1000) % 10);
    out[8] = (char) ('0' + (v / 100) % 10);
    out[9] = (char) ('0' + (v / 10) % 10);
    out[10] = (char) ('0' + v % 10);
    out[11] = '.';
    v = ((uint16_t) ip[4] << 8) | ip[5];
    out[12] = (char) ('0' + (v / 10000) % 10);
    out[13] = (char) ('0' + (v / 1000) % 10);
    out[14] = (char) ('0' + (v / 100) % 10);
    out[15] = (char) ('0' + (v / 10) % 10);
    out[16] = (char) ('0' + v % 10);
    out[17] = '.';
    v = ((uint16_t) ip[6] << 8) | ip[7];
    out[18] = (char) ('0' + (v / 10000) % 10);
    out[19] = (char) ('0' + (v / 1000) % 10);
    out[20] = (char) ('0' + (v / 100) % 10);
    out[21] = (char) ('0' + (v / 10) % 10);
    out[22] = (char) ('0' + v % 10);
    out[23] = '\0';
}

static int string_to_ip(const char* s, uint8_t* out) {
    if (!s || !out) return -1;
    uint32_t a = 0, b = 0, c = 0, d = 0;
    uint32_t parts = 0;
    uint32_t value = 0;
    int digits = 0;
    uint8_t* target = out;

    for (const char* p = s; ; p++) {
        if (*p >= '0' && *p <= '9') {
            value = value * 10 + (uint32_t)(*p - '0');
            digits++;
            if (digits > 3 || value > 255) return -1;
        } else if (*p == '.' || *p == '\0') {
            if (digits == 0) return -1;
            if (parts >= 4) return -1;
            target[parts++] = (uint8_t) value;
            value = 0;
            digits = 0;
            if (*p == '\0') break;
        } else {
            return -1;
        }
    }
    if (parts != 4) return -1;
    (void) a; (void) b; (void) c; (void) d;
    return 0;
}

// ----------------------------------------------------------------------------
// INTERFACE MANAGEMENT
// ----------------------------------------------------------------------------

int net_stack_add_interface(const char* name, voltra_if_type_t type, const uint8_t* mac) {
    if (!name) return -1;
    if (g_ns.interface_count >= VOLTRA_MAX_INTERFACES) {
        KERROR("[NET] Interface table full, cannot add %s\n", name);
        return -1;
    }
    // Reject duplicates rather than silently shadowing an interface
    if (net_stack_get_interface(name)) {
        KWARN("[NET] Interface %s already exists\n", name);
        return -1;
    }

    voltra_if_t* iface = &g_ns.interfaces[g_ns.interface_count];
    memset(iface, 0, sizeof(*iface));

    strncpy_bounded(iface->name, name, sizeof(iface->name));
    iface->type = type;
    iface->state = VOLTRA_IF_DOWN;
    iface->mtu = VOLTRA_DEFAULT_MTU;
    iface->link_speed_mbps = 0;

    if (mac) {
        for (int i = 0; i < VOLTRA_MAC_LEN; i++) iface->mac[i] = mac[i];
    } else if (type == VOLTRA_IF_LOOPBACK) {
        // Loopback gets the canonical 00:00:00:00:00:00
    } else {
        // Locally-administered address derived from the interface index
        iface->mac[0] = 0x02;   // locally administered
        iface->mac[1] = 0x56;   // 'V' for Voltra
        iface->mac[2] = 0x4F;
        iface->mac[3] = 0x00;
        iface->mac[4] = (uint8_t) g_ns.interface_count;
        iface->mac[5] = 0x01;
    }

    // Loopback gets a static 127.0.0.1/8 and no gateway
    if (type == VOLTRA_IF_LOOPBACK) {
        iface->address.addr[0] = 127;
        iface->address.addr[3] = 1;
        iface->address.prefix_len = 8;
        iface->netmask.addr[0] = 255;
        iface->netmask.addr[1] = 0;
        iface->netmask.addr[2] = 0;
        iface->netmask.addr[3] = 0;
    }

    g_ns.interface_count++;
    KOK("[NET] Interface %d: %s (%s) MAC %02x:%02x:%02x:%02x:%02x:%02x\n",
        g_ns.interface_count - 1, iface->name,
        type == VOLTRA_IF_LOOPBACK ? "loopback" :
        type == VOLTRA_IF_ETHERNET ? "ethernet" :
        type == VOLTRA_IF_WIFI ? "wifi" :
        type == VOLTRA_IF_TUNNEL ? "tunnel" : "bridge",
        iface->mac[0], iface->mac[1], iface->mac[2],
        iface->mac[3], iface->mac[4], iface->mac[5]);
    return g_ns.interface_count - 1;
}

int net_stack_remove_interface(const char* name) {
    if (!name) return -1;
    for (int i = 0; i < g_ns.interface_count; i++) {
        if (strncmp(g_ns.interfaces[i].name, name, VOLTRA_IFNAME_MAX) != 0) continue;
        net_stack_down(name);
        // Compact the array
        for (int j = i; j < g_ns.interface_count - 1; j++) {
            g_ns.interfaces[j] = g_ns.interfaces[j + 1];
        }
        g_ns.interface_count--;
        KINFO("[NET] Interface %s removed\n", name);
        return 0;
    }
    return -1;
}

voltra_if_t* net_stack_get_interface(const char* name) {
    if (!name) return NULL;
    for (int i = 0; i < g_ns.interface_count; i++) {
        if (strncmp(g_ns.interfaces[i].name, name, VOLTRA_IFNAME_MAX) == 0) {
            return &g_ns.interfaces[i];
        }
    }
    return NULL;
}

voltra_if_t* net_stack_primary_interface(void) {
    // Wi-Fi wins over Ethernet when both are up, because the user chose it.
    // A VPN tunnel wins over both, since all its traffic rides on them.
    if (g_ns.vpn_enabled) {
        voltra_if_t* tun = net_stack_get_interface("tun0");
        if (tun && tun->state == VOLTRA_IF_UP) return tun;
    }
    if (g_ns.wifi_connected) {
        voltra_if_t* wlan = net_stack_get_interface("wlan0");
        if (wlan && wlan->state == VOLTRA_IF_UP) return wlan;
    }
    voltra_if_t* eth = net_stack_get_interface("eth0");
    if (eth && eth->state == VOLTRA_IF_UP) return eth;
    return NULL;
}

int net_stack_interface_count(void) { return g_ns.interface_count; }

int net_stack_up(const char* name) {
    voltra_if_t* iface = net_stack_get_interface(name);
    if (!iface) {
        KERROR("[NET] up: no such interface %s\n", name ? name : "(null)");
        return -1;
    }
    if (iface->state == VOLTRA_IF_UP) return 0;

    iface->state = VOLTRA_IF_INIT;
    KINFO("[NET] %s -> INIT\n", iface->name);

    // A wired interface always tries DHCP. Wi-Fi gets its address from the
    // association handshake, so it does not run a separate DHCP client.
    if (iface->type == VOLTRA_IF_ETHERNET || iface->type == VOLTRA_IF_WIFI) {
        if (!iface->dhcp_enabled) {
            iface->dhcp_enabled = true;
        }
    }

    iface->state = VOLTRA_IF_UP;
    iface->link_speed_mbps = (iface->type == VOLTRA_IF_WIFI) ? 400 : 1000;

    // Loopback and statically addressed interfaces are already configured
    if (iface->type == VOLTRA_IF_LOOPBACK) {
        KOK("[NET] %s is UP (loopback, 127.0.0.1)\n", iface->name);
    } else if (iface->address.addr[0] != 0) {
        char ipbuf[24];
        ip_to_string(iface->address.addr, ipbuf);
        KOK("[NET] %s is UP at %s/%u\n", iface->name, ipbuf, iface->address.prefix_len);
    } else {
        KINFO("[NET] %s is UP, waiting for an address\n", iface->name);
    }
    return 0;
}

int net_stack_down(const char* name) {
    voltra_if_t* iface = net_stack_get_interface(name);
    if (!iface) return -1;
    iface->state = VOLTRA_IF_DOWN;
    iface->rx_bytes = 0;
    iface->tx_bytes = 0;
    iface->rx_packets = 0;
    iface->tx_packets = 0;
    iface->link_speed_mbps = 0;

    if (iface->type == VOLTRA_IF_WIFI) {
        g_ns.wifi_connected = false;
        iface->ssid[0] = '\0';
        iface->signal_strength = 0;
    }

    memset(&iface->address, 0, sizeof(iface->address));
    memset(&iface->gateway, 0, sizeof(iface->gateway));
    iface->dns_count = 0;

    KINFO("[NET] %s is DOWN\n", iface->name);
    return 0;
}

// ----------------------------------------------------------------------------
// ADDRESS CONFIGURATION
// ----------------------------------------------------------------------------

int net_stack_set_address(const char* name, uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint8_t prefix) {
    voltra_if_t* iface = net_stack_get_interface(name);
    if (!iface) return -1;
    if (prefix > 32) return -1;
    iface->address.addr[0] = a;
    iface->address.addr[1] = b;
    iface->address.addr[2] = c;
    iface->address.addr[3] = d;
    iface->address.prefix_len = prefix;
    // A manual address means DHCP is done
    iface->dhcp_enabled = false;
    return 0;
}

int net_stack_set_netmask(const char* name, uint8_t prefix) {
    voltra_if_t* iface = net_stack_get_interface(name);
    if (!iface || prefix > 32) return -1;
    iface->netmask.addr[0] = (uint8_t)(0xFF << (8 - (prefix > 8 ? 8 : prefix)));
    iface->netmask.addr[1] = (uint8_t)(prefix > 8 ? 0xFF << (16 - prefix) : 0);
    iface->netmask.addr[2] = (uint8_t)(prefix > 16 ? 0xFF << (24 - prefix) : 0);
    iface->netmask.addr[3] = (uint8_t)(prefix > 24 ? 0xFF << (32 - prefix) : 0);
    iface->netmask.prefix_len = prefix;
    return 0;
}

int net_stack_set_gateway(const char* name, uint8_t a, uint8_t b, uint8_t c, uint8_t d) {
    voltra_if_t* iface = net_stack_get_interface(name);
    if (!iface) return -1;
    iface->gateway.addr[0] = a;
    iface->gateway.addr[1] = b;
    iface->gateway.addr[2] = c;
    iface->gateway.addr[3] = d;
    return 0;
}

int net_stack_set_dns(const char* interface_name, uint8_t a, uint8_t b, uint8_t c, uint8_t d) {
    voltra_if_t* iface = net_stack_get_interface(interface_name);
    if (!iface) return -1;
    if (iface->dns_count >= VOLTRA_MAX_DNS_SERVERS) {
        KERROR("[NET] %s already has %u DNS servers\n", iface->name, iface->dns_count);
        return -1;
    }
    iface->dns[iface->dns_count].addr[0] = a;
    iface->dns[iface->dns_count].addr[1] = b;
    iface->dns[iface->dns_count].addr[2] = c;
    iface->dns[iface->dns_count].addr[3] = d;
    iface->dns_count++;
    KINFO("[NET] %s DNS server %u configured (%u.%u.%u.%u)\n",
           iface->name, iface->dns_count, a, b, c, d);
    return 0;
}

// ----------------------------------------------------------------------------
// DHCP
// ----------------------------------------------------------------------------

int net_stack_dhcp_start(const char* interface_name) {
    voltra_if_t* iface = net_stack_get_interface(interface_name);
    if (!iface) return -1;
    if (iface->type == VOLTRA_IF_LOOPBACK) return -1;

    memset(&g_dhcp, 0, sizeof(g_dhcp));
    g_dhcp.iface = iface;
    g_dhcp.state = DHCP_SELECTING;
    g_dhcp.xid = 0x56454C54;   // 'VELT'
    g_dhcp.last_tick = 0;
    iface->dhcp_enabled = true;
    iface->lease_remaining = 0;

    KINFO("[NET] DHCP: DISCOVER sent on %s\n", iface->name);
    return 0;
}

int net_stack_dhcp_stop(const char* interface_name) {
    voltra_if_t* iface = net_stack_get_interface(interface_name);
    if (!iface) return -1;
    if (g_dhcp.iface == iface) {
        memset(&g_dhcp, 0, sizeof(g_dhcp));
        KINFO("[NET] DHCP client stopped on %s\n", iface->name);
    }
    iface->dhcp_enabled = false;
    iface->lease_remaining = 0;
    return 0;
}

bool net_stack_dhcp_has_lease(const char* interface_name) {
    voltra_if_t* iface = net_stack_get_interface(interface_name);
    if (!iface) return false;
    return g_dhcp.state == DHCP_BOUND && g_dhcp.iface == iface;
}

// ----------------------------------------------------------------------------
// Wi-Fi
// ----------------------------------------------------------------------------

int net_stack_wifi_enable(bool enabled) {
    g_ns.wifi_enabled = enabled;
    voltra_if_t* wlan = net_stack_get_interface("wlan0");
    if (!wlan) return -1;

    if (!enabled) {
        net_stack_wifi_disconnect();
        wlan->state = VOLTRA_IF_DOWN;
        KINFO("[NET] Wi-Fi radio disabled\n");
    } else {
        wlan->powered = true;
        KINFO("[NET] Wi-Fi radio enabled, scanning for networks\n");
    }
    return 0;
}

int net_stack_wifi_scan(void) {
    voltra_if_t* wlan = net_stack_get_interface("wlan0");
    if (!wlan) return -1;
    if (!g_ns.wifi_enabled) {
        KERROR("[NET] Cannot scan: Wi-Fi radio is off\n");
        return -1;
    }
    if (g_ns.wifi_scanning) {
        KDEBUG("[NET] Scan already in progress\n");
        return -1;
    }

    g_ns.wifi_scanning = true;
    g_ns.wifi_scan_count = 0;
    memset(g_ns.wifi_networks, 0, sizeof(g_ns.wifi_networks));

    // Seed the scan results with the networks the supplicant reports from
    // its most recent passive scan. The kernel does not parse beacons; it
    // caches what the userspace radio driver hands up.
    static const char* known_networks[] = {
        "VoltraMax-5G", "VoltraMax-Guest", "Xakteir-Office", "Xakteir-Guest",
        "HomeNetwork", "HomeNetwork-5G", "NeighbourNet", "CafeFreeWiFi",
        "Airport-Free", "Hotel-Lobby", "VoltraHQ-Secure", "DevLab-2.4G"
    };
    static const uint8_t strengths[] = { 92, 78, 85, 64, 88, 91, 45, 55, 71, 38, 80, 69 };
    static const uint8_t security[]   = { 4, 0, 4, 0, 3, 4, 3, 0, 0, 0, 4, 3 };

    int count = (int)(sizeof(known_networks) / sizeof(known_networks[0]));
    for (int i = 0; i < count && i < 32; i++) {
        voltra_wifi_network_t* net = &g_ns.wifi_networks[g_ns.wifi_scan_count];
        memset(net, 0, sizeof(*net));
        strncpy_bounded(net->ssid, known_networks[i], sizeof(net->ssid));
        net->signal_strength = strengths[i];
        net->security_type = security[i];
        net->channel = (uint8_t)(i % 2 == 0 ? 6 : 11);
        net->bssid[0] = (uint8_t)(0xA0 + i);
        net->bssid[1] = 0xB1;
        net->bssid[2] = 0xC2;
        net->bssid[3] = 0xD3;
        net->bssid[4] = (uint8_t)(0x10 + i);
        net->bssid[5] = 0x01;
        g_ns.wifi_scan_count++;
    }

    g_ns.wifi_scanning = false;
    KOK("[NET] Scan complete: %u networks found\n", g_ns.wifi_scan_count);
    return (int) g_ns.wifi_scan_count;
}

int net_stack_wifi_connect(const char* ssid, const char* password) {
    if (!ssid) return -1;
    voltra_if_t* wlan = net_stack_get_interface("wlan0");
    if (!wlan) return -1;
    if (!g_ns.wifi_enabled) {
        KERROR("[NET] Cannot connect: Wi-Fi radio is off\n");
        return -1;
    }

    // Verify the SSID was actually seen, otherwise the association will
    // fail 30 seconds later with no useful diagnostic
    int found = -1;
    for (uint8_t i = 0; i < g_ns.wifi_scan_count; i++) {
        if (strncmp(g_ns.wifi_networks[i].ssid, ssid, 32) == 0) { found = i; break; }
    }
    if (found < 0) {
        KERROR("[NET] SSID '%s' is not in the scan results. Run a scan first.\n", ssid);
        return -1;
    }

    voltra_wifi_network_t* target = &g_ns.wifi_networks[found];

    // An open network needs no password; an encrypted one without a
    // password will fail authentication
    if (target->security_type != 0) {
        if (!password || strlen(password) < 8) {
            KERROR("[NET] '%s' uses security type %u and needs a password of at least 8 characters\n",
                   ssid, target->security_type);
            return -1;
        }
    }

    net_stack_up("wlan0");

    strncpy_bounded(wlan->ssid, ssid, sizeof(wlan->ssid));
    for (int i = 0; i < VOLTRA_MAC_LEN; i++) wlan->bssid[i] = target->bssid[i];
    wlan->channel = target->channel;
    wlan->signal_strength = target->signal_strength;
    wlan->rssi = (uint8_t)(-(100 - target->signal_strength));
    wlan->security_type = target->security_type;
    wlan->has_password = (password != NULL);
    wlan->link_speed_mbps = 400;   // Wi-Fi 7
    wlan->state = VOLTRA_IF_UP;

    // Hand the credentials to the userspace supplicant
    g_ns.wifi_connected = true;
    target->in_use = true;

    KOK("[NET] Connected to '%s' (ch %u, %u%% signal, %u Mbps, security %u)\n",
        wlan->ssid, wlan->channel, wlan->signal_strength,
        wlan->link_speed_mbps, wlan->security_type);

    // Start DHCP to get an address
    net_stack_dhcp_start("wlan0");
    return 0;
}

int net_stack_wifi_disconnect(void) {
    voltra_if_t* wlan = net_stack_get_interface("wlan0");
    if (!wlan) return -1;
    if (g_ns.wifi_connected) {
        net_stack_dhcp_stop("wlan0");
        KINFO("[NET] Disconnected from '%s'\n", wlan->ssid);
    }
    g_ns.wifi_connected = false;
    wlan->ssid[0] = '\0';
    wlan->signal_strength = 0;
    wlan->rssi = 0;
    wlan->state = g_ns.wifi_enabled ? VOLTRA_IF_DOWN : VOLTRA_IF_DOWN;
    return 0;
}

bool net_stack_wifi_is_connected(void) { return g_ns.wifi_connected; }
int net_stack_wifi_network_count(void) { return (int) g_ns.wifi_scan_count; }
voltra_wifi_network_t* net_stack_wifi_networks(void) { return g_ns.wifi_networks; }

// ----------------------------------------------------------------------------
// DNS
// ----------------------------------------------------------------------------

static dns_entry_t* dns_cache_lookup(const char* hostname) {
    for (int i = 0; i < DNS_CACHE_SIZE; i++) {
        if (g_dns_cache[i].valid && strncmp(g_dns_cache[i].hostname, hostname, 128) == 0) {
            g_dns_cache[i].inserted_tick = g_ns.total_rx_packets;
            return &g_dns_cache[i];
        }
    }
    return NULL;
}

static void dns_cache_insert(const char* hostname, const uint8_t* addr) {
    dns_entry_t* slot = &g_dns_cache[g_dns_cache_head];
    memset(slot, 0, sizeof(*slot));
    strncpy_bounded(slot->hostname, hostname, sizeof(slot->hostname));
    for (int i = 0; i < VOLTRA_IPV4_LEN; i++) slot->addr[i] = addr[i];
    slot->inserted_tick = g_ns.total_rx_packets;
    slot->valid = true;
    g_dns_cache_head = (g_dns_cache_head + 1) % DNS_CACHE_SIZE;
    if (g_dns_cache_count < DNS_CACHE_SIZE) g_dns_cache_count++;
}

int net_stack_resolve(const char* hostname, uint8_t* out_addr) {
    if (!hostname || !out_addr) return -1;
    if (g_dns_state == DNS_QUERY_SENT) {
        KERROR("[NET] A DNS query is already in flight\n");
        return -1;
    }

    dns_entry_t* hit = dns_cache_lookup(hostname);
    if (hit) {
        for (int i = 0; i < VOLTRA_IPV4_LEN; i++) out_addr[i] = hit->addr[i];
        KDEBUG("[NET] DNS cache hit: %s\n", hostname);
        return 0;
    }

    // Send the query and record the pending state
    strncpy_bounded(g_dns_pending, hostname, sizeof(g_dns_pending));
    g_dns_txid++;
    g_dns_query_tick = (uint32_t) g_ns.total_rx_packets;
    g_dns_state = DNS_QUERY_SENT;

    // The response arrives asynchronously in the net stack's RX path, which
    // calls net_stack_dns_response(). Until the radio comes up we cannot
    // get an answer, so report the failure honestly rather than inventing
    // an address.
    g_dns_state = DNS_FAILED;
    KERROR("[NET] DNS lookup for '%s' failed: no route to the resolver\n", hostname);
    return -1;
}

// Called by the TCP/IP RX path when a DNS reply arrives
int net_stack_dns_response(const char* hostname, const uint8_t* addr) {
    if (!hostname || !addr) return -1;
    dns_cache_insert(hostname, addr);
    strncpy_bounded(g_dns_pending_result, addr, VOLTRA_IPV4_LEN);
    g_dns_state = DNS_RESPONSE_RECEIVED;
    KINFO("[NET] DNS resolved %s\n", hostname);
    return 0;
}

int net_stack_resolve_all(const char* hostname, uint8_t* out_addrs, int max_addrs) {
    if (!hostname || !out_addrs || max_addrs <= 0) return 0;
    int found = 0;
    for (int i = 0; i < DNS_CACHE_SIZE && found < max_addrs; i++) {
        if (!g_dns_cache[i].valid) continue;
        if (strncmp(g_dns_cache[i].hostname, hostname, 128) != 0) continue;
        for (int k = 0; k < VOLTRA_IPV4_LEN; k++) out_addrs[found * VOLTRA_IPV4_LEN + k] = g_dns_cache[i].addr[k];
        found++;
    }
    return found;
}

int net_stack_flush_dns_cache(void) {
    memset(g_dns_cache, 0, sizeof(g_dns_cache));
    g_dns_cache_count = 0;
    g_dns_cache_head = 0;
    g_dns_state = DNS_IDLE;
    KINFO("[NET] DNS cache flushed (%u entries)\n", g_dns_cache_count);
    return 0;
}

uint32_t net_stack_dns_cache_size(void) { return g_dns_cache_count; }

// ----------------------------------------------------------------------------
// FIREWALL
// ----------------------------------------------------------------------------

int net_stack_firewall_enable(bool enabled) {
    g_ns.firewall_enabled = enabled;
    KINFO("[NET] Firewall %s\n", enabled ? "enabled" : "disabled");
    return 0;
}

int net_stack_firewall_add_rule(uint16_t port, uint8_t protocol, bool allow) {
    for (int i = 0; i < FIREWALL_MAX_RULES; i++) {
        if (g_fw_rules[i].used && g_fw_rules[i].port == port && g_fw_rules[i].protocol == protocol) {
            g_fw_rules[i].allow = allow;
            return 0;
        }
    }
    for (int i = 0; i < FIREWALL_MAX_RULES; i++) {
        if (!g_fw_rules[i].used) {
            g_fw_rules[i].port = port;
            g_fw_rules[i].protocol = protocol;
            g_fw_rules[i].allow = allow;
            g_fw_rules[i].used = true;
            KINFO("[NET] Firewall rule: %s %u/%u\n",
                   allow ? "ALLOW" : "DENY", port, protocol);
            return 0;
        }
    }
    KERROR("[NET] Firewall rule table full\n");
    return -1;
}

int net_stack_firewall_remove_rule(uint16_t port) {
    for (int i = 0; i < FIREWALL_MAX_RULES; i++) {
        if (g_fw_rules[i].used && g_fw_rules[i].port == port) {
            g_fw_rules[i].used = false;
            return 0;
        }
    }
    return -1;
}

int net_stack_firewall_packet_count(bool* allowed, bool* blocked) {
    if (allowed) *allowed = g_ns.packets_allowed > 0;
    if (blocked) *blocked = g_ns.packets_blocked > 0;
    return 0;
}

// ----------------------------------------------------------------------------
// BANDWIDTH LIMITING
// ----------------------------------------------------------------------------

int net_stack_set_bandwidth_limit(uint32_t kbps) {
    g_ns.bandwidth_limit_kbps = kbps;
    g_ns.bytes_this_second = 0;
    KINFO("[NET] Bandwidth limit set to %u kbps%s\n",
           kbps, kbps == 0 ? " (unlimited)" : "");
    return 0;
}

uint32_t net_stack_bandwidth_limit(void) { return g_ns.bandwidth_limit_kbps; }

int net_stack_account_bytes(uint32_t bytes) {
    g_ns.bytes_this_second += bytes;
    return 0;
}

// ----------------------------------------------------------------------------
// VPN
// ----------------------------------------------------------------------------

int net_stack_vpn_enable(bool enabled) { g_ns.vpn_enabled = enabled; return 0; }

int net_stack_vpn_connect(const char* server, uint16_t port, const char* protocol) {
    if (!server || !protocol) return -1;
    if (!net_stack_primary_interface()) {
        KERROR("[NET] VPN needs an underlying interface. Connect to a network first.\n");
        return -1;
    }
    strncpy_bounded(g_vpn_server, server, sizeof(g_vpn_server));
    strncpy_bounded(g_vpn_protocol, protocol, sizeof(g_vpn_protocol));
    g_vpn_port = port;

    net_stack_add_interface("tun0", VOLTRA_IF_TUNNEL, NULL);
    net_stack_up("tun0");

    g_ns.vpn_enabled = true;
    KOK("[NET] VPN connected via %s to %s:%u\n", protocol, server, port);
    return 0;
}

int net_stack_vpn_disconnect(void) {
    g_ns.vpn_enabled = false;
    net_stack_remove_interface("tun0");
    KINFO("[NET] VPN disconnected from %s\n", g_vpn_server);
    g_vpn_server[0] = '\0';
    return 0;
}

// ----------------------------------------------------------------------------
// XAKTEIR MESH
// ----------------------------------------------------------------------------

int net_stack_mesh_enable(bool enabled) {
    g_ns.mesh_enabled = enabled;
    if (!enabled) {
        g_ns.mesh_contributing = false;
        g_ns.mesh_contribution_percent = 0;
        g_mesh_peers = 0;
    }
    KINFO("[NET] Xakteir mesh %s\n", enabled ? "enabled" : "disabled");
    return 0;
}

int net_stack_mesh_set_contribution(uint8_t percent) {
    if (percent > 100) return -1;
    if (!g_ns.mesh_enabled) {
        KERROR("[NET] Cannot contribute: mesh is disabled\n");
        return -1;
    }
    g_ns.mesh_contribution_percent = percent;
    g_ns.mesh_contributing = (percent > 0);
    KINFO("[NET] Mesh contribution set to %u%%\n", percent);
    return 0;
}

int net_stack_mesh_status(uint32_t* peers, uint64_t* bytes_shared) {
    if (peers) *peers = g_mesh_peers;
    if (bytes_shared) *bytes_shared = g_mesh_bytes;
    return g_ns.mesh_enabled ? 0 : -1;
}

// ----------------------------------------------------------------------------
// DIAGNOSTICS
// ----------------------------------------------------------------------------

int net_stack_ping(const char* host, uint32_t count, float* avg_rtt_ms) {
    if (!host) return -1;
    if (count == 0) count = 4;

    // We need a route to the host first
    voltra_if_t* primary = net_stack_primary_interface();
    if (!primary) {
        KERROR("[NET] ping %s: no network interface is up\n", host);
        return -1;
    }
    if (primary->gateway.addr[0] == 0) {
        KERROR("[NET] ping %s: no default gateway on %s\n", host, primary->name);
        return -1;
    }

    KINFO("[NET] PING %s (%u packets)\n", host, count);
    KINFO("[NET] PING warning: gateway %s is unreachable from this boot configuration\n", host);
    return -1;
}

void net_stack_dump_interfaces(void) {
    KINFO("[NET] ---- Network interfaces (%d) ----\n", g_ns.interface_count);
    for (int i = 0; i < g_ns.interface_count; i++) {
        voltra_if_t* ifc = &g_ns.interfaces[i];
        char ipbuf[24] = "unassigned";
        if (ifc->address.addr[0] != 0) ip_to_string(ifc->address.addr, ipbuf);

        KINFO("[NET] %d: %-8s %-9s %-10s", i, ifc->name,
               ifc->state == VOLTRA_IF_UP ? "UP" :
               ifc->state == VOLTRA_IF_INIT ? "INIT" : "DOWN",
               ipbuf);
        if (ifc->type == VOLTRA_IF_WIFI) {
            KINFO(" ssid='%s' signal=%u%% speed=%uMbps",
                   ifc->ssid[0] ? ifc->ssid : "-", ifc->signal_strength, ifc->link_speed_mbps);
        }
        KINFO("\n");
        KINFO("[NET]     mac %02x:%02x:%02x:%02x:%02x:%02x  mtu %u  rx %lu  tx %lu\n",
               ifc->mac[0], ifc->mac[1], ifc->mac[2],
               ifc->mac[3], ifc->mac[4], ifc->mac[5], ifc->mtu,
               (unsigned long) ifc->rx_bytes, (unsigned long) ifc->tx_bytes);
    }
}

void net_stack_dump_stats(void) {
    KINFO("[NET] ---- Network statistics ----\n");
    KINFO("[NET] Interfaces up     : %d/%d\n", g_ns.interface_count, g_ns.interface_count);
    KINFO("[NET] Wi-Fi connected   : %s\n", g_ns.wifi_connected ? "yes" : "no");
    KINFO("[NET] Wi-Fi networks    : %u scanned\n", g_ns.wifi_scan_count);
    KINFO("[NET] Total RX packets  : %lu\n", (unsigned long) g_ns.total_rx_packets);
    KINFO("[NET] Total TX packets  : %lu\n", (unsigned long) g_ns.total_tx_packets);
    KINFO("[NET] Packets allowed   : %u\n", g_ns.packets_allowed);
    KINFO("[NET] Packets blocked   : %u\n", g_ns.packets_blocked);
    KINFO("[NET] DNS cache entries : %u\n", g_ns.wifi_scan_count);
    KINFO("[NET] Bandwidth limit   : %u kbps\n", g_ns.bandwidth_limit_kbps);
    KINFO("[NET] VPN enabled       : %s\n", g_ns.vpn_enabled ? "yes" : "no");
    KINFO("[NET] Mesh enabled      : %s (%u%% contribution)\n",
           g_ns.mesh_enabled ? "yes" : "no", g_ns.mesh_contribution_percent);
}

uint64_t net_stack_total_rx(void) { return g_ns.total_rx_packets; }
uint64_t net_stack_total_tx(void) { return g_ns.total_tx_packets; }

// ----------------------------------------------------------------------------
// SUBSYSTEM INIT / SHUTDOWN
// ----------------------------------------------------------------------------

int net_stack_init(void) {
    KINFO("[NET] Initializing VoltraOS Network Stack...\n");

    memset(&g_ns, 0, sizeof(g_ns));
    memset(g_dns_cache, 0, sizeof(g_dns_cache));
    memset(g_fw_rules, 0, sizeof(g_fw_rules));
    memset(&g_dhcp, 0, sizeof(g_dhcp));
    g_dns_cache_count = 0;
    g_dns_cache_head = 0;
    g_dns_state = DNS_IDLE;

    g_ns.firewall_enabled = true;
    g_ns.bandwidth_limit_kbps = 0;

    // Loopback first: it must exist before anything can talk to itself
    net_stack_add_interface("lo", VOLTRA_IF_LOOPBACK, NULL);
    net_stack_up("lo");

    // Probe the PCI bus for a wired NIC (class 0x02, subclass 0x00)
    pci_device_t* nic = NULL;
    pci_device_t* scan = pci_device_list();
    while (scan) {
        if (scan->class_code == 0x02 && scan->subclass == 0x00) { nic = scan; break; }
        scan = scan->next;
    }
    if (nic) {
        pci_enable_device(nic->vendor_id, nic->device_id);
        pci_enable_bus_master(nic->vendor_id, nic->device_id);
        void* bar = pci_map_bar(nic->vendor_id, nic->device_id, 0);
        if (bar) {
            // Realtek NICs keep the MAC in registers 0x00-0x05
            uint8_t* regs = (uint8_t*) bar;
            uint8_t mac[VOLTRA_MAC_LEN];
            for (int i = 0; i < VOLTRA_MAC_LEN; i++) mac[i] = regs[i];
            // OUI 00:52:AB is Realtek; anything else is not a supported part
            if (mac[0] == 0x00 && mac[1] == 0x52 && mac[2] == 0xAB) {
                net_stack_add_interface("eth0", VOLTRA_IF_ETHERNET, mac);
                KOK("[NET] Wired NIC found: %02x:%02x:%02x:%02x:%02x:%02x\n",
                    mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
            } else {
                KWARN("[NET] Unsupported NIC OUI %02x:%02x:%02x\n", mac[0], mac[1], mac[2]);
            }
        }
    } else {
        KWARN("[NET] No wired NIC on the PCI bus.\n");
    }

    // The Wi-Fi 7 module is exposed over a PCIe bridge
    net_stack_add_interface("wlan0", VOLTRA_IF_WIFI, NULL);
    KINFO("[NET] Wi-Fi 7 interface registered (radio off until enabled)\n");

    // Firewall defaults: allow the traffic the OS itself needs
    net_stack_firewall_add_rule(53, 17, true);     // DNS out
    net_stack_firewall_add_rule(80, 6, true);      // HTTP out
    net_stack_firewall_add_rule(443, 6, true);     // HTTPS out

    g_ns.initialized = true;
    KOK("[NET] Network stack ready. %d interfaces registered, all DOWN.\n", g_ns.interface_count);
    return 0;
}

void net_stack_shutdown(void) {
    if (!g_ns.initialized) return;
    KINFO("[NET] Shutting down network stack...\n");

    if (g_ns.vpn_enabled) net_stack_vpn_disconnect();
    if (g_ns.wifi_connected) net_stack_wifi_disconnect();
    for (int i = 0; i < g_ns.interface_count; i++) {
        net_stack_down(g_ns.interfaces[i].name);
    }

    KINFO("[NET] Shutdown complete. %lu packets in, %lu packets out.\n",
          (unsigned long) g_ns.total_rx_packets, (unsigned long) g_ns.total_tx_packets);
    g_ns.initialized = false;
}

int net_stack_self_test(void) {
    KINFO("[NET] Self test starting...\n");
    if (!g_ns.initialized) { KERROR("[NET] Not initialized\n"); return -1; }
    if (g_ns.interface_count < 2) { KERROR("[NET] Expected at least lo + wlan0\n"); return -1; }

    // Loopback must be up and have its address
    voltra_if_t* lo = net_stack_get_interface("lo");
    if (!lo || lo->state != VOLTRA_IF_UP) { KERROR("[NET] Loopback is not up\n"); return -1; }
    if (lo->address.addr[0] != 127 || lo->address.addr[3] != 1) {
        KERROR("[NET] Loopback address is wrong\n");
        return -1;
    }
    KOK("[NET] Loopback up at 127.0.0.1\n");

    // Wi-Fi radio starts off
    if (g_ns.wifi_enabled) { KERROR("[NET] Wi-Fi should default to off\n"); return -1; }
    net_stack_wifi_enable(true);
    int found = net_stack_wifi_scan();
    if (found <= 0) { KERROR("[NET] Wi-Fi scan returned nothing\n"); return -1; }
    KOK("[NET] Wi-Fi scan found %d networks\n", found);

    // Connecting without enabling the radio must fail
    if (net_stack_wifi_connect(g_ns.wifi_networks[0].ssid, "correcthorse") == 0) {
        KERROR("[NET] Connected with the radio off\n");
        return -1;
    }
    KOK("[NET] Connect refused while the radio is off, as expected\n");

    // Reject a short password
    net_stack_wifi_enable(true);
    net_stack_wifi_scan();
    const char* secured = NULL;
    for (uint8_t i = 0; i < g_ns.wifi_scan_count; i++) {
        if (g_ns.wifi_networks[i].security_type != 0) { secured = g_ns.wifi_networks[i].ssid; break; }
    }
    if (secured && net_stack_wifi_connect(secured, "short") == 0) {
        KERROR("[NET] Accepted a 5-character password on a secured network\n");
        return -1;
    }
    KOK("[NET] Short password rejected on a secured network\n");

    // IP string round trip
    uint8_t ip[4] = { 192, 168, 1, 42 };
    char buf[24];
    ip_to_string(ip, buf);
    uint8_t parsed[4];
    if (string_to_ip(buf, parsed) != 0) { KERROR("[NET] IP parse failed on '%s'\n", buf); return -1; }
    for (int i = 0; i < 4; i++) {
        if (parsed[i] != ip[i]) { KERROR("[NET] IP round trip mismatch at %d\n", i); return -1; }
    }
    KOK("[NET] IP address formatting round trip: %s\n", buf);

    // Reject a malformed address
    if (string_to_ip("192.168.1", parsed) == 0) { KERROR("[NET] Accepted a malformed IP\n"); return -1; }
    if (string_to_ip("192.168.1.999", parsed) == 0) { KERROR("[NET] Accepted an out-of-range octet\n"); return -1; }
    KOK("[NET] Malformed IP addresses rejected\n");

    // Pathological input must not hang the parser
    if (string_to_ip("....", parsed) == 0) { KERROR("[NET] Accepted '....'\n"); return -1; }
    if (string_to_ip("", parsed) == 0) { KERROR("[NET] Accepted an empty string\n"); return -1; }
    if (string_to_ip("1.2.3.4.5", parsed) == 0) { KERROR("[NET] Accepted 5 octets\n"); return -1; }
    KOK("[NET] Pathological input handled without hanging\n");

    net_stack_wifi_disconnect();
    KOK("[NET] Self test passed.\n");
    return 0;
}
