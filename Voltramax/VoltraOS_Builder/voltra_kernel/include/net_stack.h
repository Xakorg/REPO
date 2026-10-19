/**
 * ============================================================================
 * VOLTRA OS KERNEL - NETWORK STACK INITIALIZER (net_stack_init)
 * ============================================================================
 *
 * The existing net.h/net.c implements the full sk_buff-based TCP/IP stack.
 * net_stack.h is the SUBSYSTEM entry point: it brings up the interfaces,
 * starts DHCP, resolves DNS, and wires the stack into the socket layer.
 *
 * WHY A SEPARATE INITIALIZER:
 * A TCP/IP stack is useless without a configured interface and an address.
 * Windows/Linux split this into a networking service; VoltraOS does the same
 * so the kernel can boot with networking DOWN and bring it up later when the
 * user picks a Wi-Fi network in the OOBE NetworkPage.
 *
 * INTERFACES SUPPORTED:
 *   eth0  - RTL8139 wired Ethernet (PCI)
 *   wlan0 - VoltraMax Wi-Fi 7 module over the SDIO/PCIe bridge
 *   tun0  - VPN tunnel created by the Xakteir Mesh client
 *   lo    - Loopback
 * ============================================================================
 */

#ifndef VOLTRA_NET_STACK_H
#define VOLTRA_NET_STACK_H

#include <stdint.h>
#include <stdbool.h>

#define VOLTRA_IFNAME_MAX      16
#define VOLTRA_MAC_LEN         6
#define VOLTRA_IPV4_LEN        4
#define VOLTRA_MAX_INTERFACES  8
#define VOLTRA_MAX_DNS_SERVERS 4
#define VOLTRA_DHCP_LEASE_TIME 86400
#define VOLTRA_DEFAULT_MTU     1500

// Interface types
typedef enum {
    VOLTRA_IF_LOOPBACK = 0,
    VOLTRA_IF_ETHERNET,
    VOLTRA_IF_WIFI,
    VOLTRA_IF_TUNNEL,
    VOLTRA_IF_BRIDGE,
    VOLTRA_IF_MAX
} voltra_if_type_t;

// Interface operational state
typedef enum {
    VOLTRA_IF_DOWN = 0,
    VOLTRA_IF_INIT,
    VOLTRA_IF_UP,
    VOLTRA_IF_TESTING
} voltra_if_state_t;

// An IPv4 address with prefix length
typedef struct {
    uint8_t addr[VOLTRA_IPV4_LEN];
    uint8_t prefix_len;
} voltra_ipv4_t;

// A network interface
typedef struct {
    char name[VOLTRA_IFNAME_MAX];        // "eth0", "wlan0"
    voltra_if_type_t type;
    voltra_if_state_t state;
    uint8_t mac[VOLTRA_MAC_LEN];
    uint32_t mtu;

    voltra_ipv4_t address;
    voltra_ipv4_t netmask;
    voltra_ipv4_t gateway;
    voltra_ipv4_t dns[VOLTRA_MAX_DNS_SERVERS];
    uint8_t dns_count;

    // Wireless specifics
    char ssid[33];
    char bssid[18];
    uint8_t channel;
    uint8_t signal_strength;             // 0-100
    int8_t  rssi;                        // negative dBm
    uint32_t link_speed_mbps;            // 1000 for gigabit, 400 for Wi-Fi 7
    bool powered;                        // the radio/port has power
    bool has_password;
    uint8_t security_type;               // 0=open, 1=WEP, 2=WPA, 3=WPA2, 4=WPA3

    // Byte counters
    uint64_t rx_bytes;
    uint64_t tx_bytes;
    uint64_t rx_packets;
    uint64_t tx_packets;
    uint32_t rx_errors;
    uint32_t tx_errors;

    // Backend driver binding
    void* driver_handle;
    bool dhcp_enabled;
    uint32_t lease_remaining;
} voltra_if_t;

// Wi-Fi scan result
typedef struct {
    char ssid[33];
    uint8_t bssid[VOLTRA_MAC_LEN];
    uint8_t channel;
    uint8_t signal_strength;             // 0-100
    uint8_t security_type;
    bool in_use;
} voltra_wifi_network_t;

// The network stack root state
typedef struct {
    bool initialized;
    voltra_if_t interfaces[VOLTRA_MAX_INTERFACES];
    int interface_count;

    bool wifi_enabled;
    bool wifi_scanning;
    bool wifi_connected;
    uint8_t wifi_scan_count;
    voltra_wifi_network_t wifi_networks[32];

    bool vpn_enabled;
    bool mesh_enabled;
    bool mesh_contributing;
    uint8_t mesh_contribution_percent;

    // Firewall
    bool firewall_enabled;
    uint32_t packets_allowed;
    uint32_t packets_blocked;

    // Bandwidth limiting (Settings page)
    uint32_t bandwidth_limit_kbps;       // 0 = unlimited
    uint64_t bytes_this_second;

    // Global counters
    uint64_t total_rx_packets;
    uint64_t total_tx_packets;
    uint32_t error_count;
} voltra_netstack_t;

// ----------------------------------------------------------------------------
// Subsystem API
// ----------------------------------------------------------------------------

// Initialize the whole network stack
int net_stack_init(void);
void net_stack_shutdown(void);

// Interface management
int net_stack_add_interface(const char* name, voltra_if_type_t type, const uint8_t* mac);
int net_stack_remove_interface(const char* name);
voltra_if_t* net_stack_get_interface(const char* name);
voltra_if_t* net_stack_primary_interface(void);
int net_stack_interface_count(void);
int net_stack_up(const char* name);
int net_stack_down(const char* name);

// Address configuration
int net_stack_set_address(const char* name, uint8_t a, uint8_t b, uint8_t c, uint8_t d, uint8_t prefix);
int net_stack_set_netmask(const char* name, uint8_t prefix);
int net_stack_set_gateway(const char* name, uint8_t a, uint8_t b, uint8_t c, uint8_t d);

// Wi-Fi
int net_stack_wifi_enable(bool enabled);
int net_stack_wifi_scan(void);
int net_stack_wifi_connect(const char* ssid, const char* password);
int net_stack_wifi_disconnect(void);
bool net_stack_wifi_is_connected(void);
int net_stack_wifi_network_count(void);
voltra_wifi_network_t* net_stack_wifi_networks(void);

// DHCP
int net_stack_dhcp_start(const char* interface_name);
int net_stack_dhcp_stop(const char* interface_name);
bool net_stack_dhcp_has_lease(const char* interface_name);

// DNS
int net_stack_set_dns(const char* interface_name, uint8_t a, uint8_t b, uint8_t c, uint8_t d);
int net_stack_resolve(const char* hostname, uint8_t* out_addr);
int net_stack_resolve_all(const char* hostname, uint8_t* out_addrs, int max_addrs);
int net_stack_flush_dns_cache(void);
uint32_t net_stack_dns_cache_size(void);

// Firewall
int net_stack_firewall_enable(bool enabled);
int net_stack_firewall_add_rule(uint16_t port, uint8_t protocol, bool allow);
int net_stack_firewall_remove_rule(uint16_t port);
int net_stack_firewall_packet_count(bool* allowed, bool* blocked);

// Bandwidth limiting
int net_stack_set_bandwidth_limit(uint32_t kbps);
uint32_t net_stack_bandwidth_limit(void);
int net_stack_account_bytes(uint32_t bytes);

// VPN tunnel
int net_stack_vpn_enable(bool enabled);
int net_stack_vpn_connect(const char* server, uint16_t port, const char* protocol);
int net_stack_vpn_disconnect(void);

// Xakteir mesh
int net_stack_mesh_enable(bool enabled);
int net_stack_mesh_set_contribution(uint8_t percent);
int net_stack_mesh_status(uint32_t* peers, uint64_t* bytes_shared);

// Diagnostics
int net_stack_ping(const char* host, uint32_t count, float* avg_rtt_ms);
void net_stack_dump_interfaces(void);
void net_stack_dump_stats(void);
int net_stack_self_test(void);
uint64_t net_stack_total_rx(void);
uint64_t net_stack_total_tx(void);

#endif // VOLTRA_NET_STACK_H
