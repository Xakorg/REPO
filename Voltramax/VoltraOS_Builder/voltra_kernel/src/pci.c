#include "pci.h"
#include "ports.h"
#include "vga.h"
#include "string.h"
#include "heap.h"

// ----------------------------------------------------------------------------
// VoltraOS Enterprise Kernel - PCI Subsystem Implementation
// ----------------------------------------------------------------------------

static pci_device_t* device_list_head = NULL;
static pci_device_t* device_list_tail = NULL;

static pci_driver_t* driver_list_head = NULL;
static pci_driver_t* driver_list_tail = NULL;

static int total_devices_found = 0;

// ============================================================================
// LOW-LEVEL CONFIGURATION SPACE ACCESS
// ============================================================================

uint32_t pci_read_dword(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset) {
    uint32_t address = (uint32_t)((bus << 16) | (slot << 11) | (func << 8) | (offset & 0xFC) | ((uint32_t)0x80000000));
    outl(PCI_CONFIG_ADDRESS, address);
    return inl(PCI_CONFIG_DATA);
}

uint16_t pci_read_word(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset) {
    uint32_t dword = pci_read_dword(bus, slot, func, offset);
    return (uint16_t)((dword >> ((offset & 2) * 8)) & 0xFFFF);
}

uint8_t pci_read_byte(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset) {
    uint16_t word = pci_read_word(bus, slot, func, offset);
    return (uint8_t)((word >> ((offset & 1) * 8)) & 0xFF);
}

void pci_write_dword(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset, uint32_t val) {
    uint32_t address = (uint32_t)((bus << 16) | (slot << 11) | (func << 8) | (offset & 0xFC) | ((uint32_t)0x80000000));
    outl(PCI_CONFIG_ADDRESS, address);
    outl(PCI_CONFIG_DATA, val);
}

void pci_write_word(uint8_t bus, uint8_t slot, uint8_t func, uint8_t offset, uint16_t val) {
    // Read the current dword, mask out the word we want to write, bitwise OR the new word, write back
    uint32_t current = pci_read_dword(bus, slot, func, offset);
    uint32_t shift = (offset & 2) * 8;
    current &= ~(0xFFFF << shift);
    current |= (val << shift);
    pci_write_dword(bus, slot, func, offset, current);
}

// ============================================================================
// VOLTRA DRIVER MODEL (VDM) REGISTRATION
// ============================================================================

void voltra_register_pci_driver(pci_driver_t* driver) {
    if (!driver) return;
    
    // Add to linked list
    driver->next = NULL;
    if (driver_list_tail) {
        driver_list_tail->next = driver;
    } else {
        driver_list_head = driver;
    }
    driver_list_tail = driver;
    
    // Match against currently discovered hardware
    pci_device_t* dev = device_list_head;
    while (dev) {
        if (!dev->driver) {
            int i = 0;
            while (driver->supported_vendors[i] != 0xFFFF) {
                if (driver->supported_vendors[i] == dev->vendor_id && driver->supported_devices[i] == dev->device_id) {
                    if (driver->probe(dev)) {
                        dev->driver = driver;
                        break;
                    }
                }
                i++;
            }
        }
        dev = dev->next;
    }
}

// ============================================================================
// BUS ENUMERATION & BAR PARSING
// ============================================================================

static void pci_parse_bars(pci_device_t* dev) {
    uint8_t header_type = pci_read_byte(dev->bus, dev->slot, dev->func, PCI_HEADER_TYPE) & ~PCI_HEADER_TYPE_MFD;
    int max_bars = (header_type == PCI_HEADER_TYPE_DEVICE) ? 6 : 2;
    
    for (int i = 0; i < max_bars; i++) {
        uint32_t offset = PCI_BAR0 + (i * 4);
        uint32_t bar_val = pci_read_dword(dev->bus, dev->slot, dev->func, offset);
        
        if (bar_val == 0) {
            dev->bars[i].size = 0;
            continue;
        }
        
        // Determine type (MMIO vs IO)
        if (bar_val & 0x01) {
            // I/O Space
            dev->bars[i].type = PCI_BAR_TYPE_IO;
            dev->bars[i].address = bar_val & ~0x03;
        } else {
            // Memory Mapped I/O (MMIO)
            dev->bars[i].type = PCI_BAR_TYPE_MMIO;
            dev->bars[i].address = bar_val & ~0x0F;
            dev->bars[i].flags = (bar_val & 0x0F);
        }
        
        // Calculate size by writing all 1s and reading back
        pci_write_dword(dev->bus, dev->slot, dev->func, offset, 0xFFFFFFFF);
        uint32_t size_val = pci_read_dword(dev->bus, dev->slot, dev->func, offset);
        pci_write_dword(dev->bus, dev->slot, dev->func, offset, bar_val); // Restore original
        
        uint32_t mask = (dev->bars[i].type == PCI_BAR_TYPE_IO) ? ~0x03 : ~0x0F;
        dev->bars[i].size = ~(size_val & mask) + 1;
    }
}

static void pci_check_function(uint8_t bus, uint8_t slot, uint8_t func) {
    uint16_t vendor_id = pci_read_word(bus, slot, func, PCI_VENDOR_ID);
    if (vendor_id == 0xFFFF) return; // Empty function
    
    uint16_t device_id = pci_read_word(bus, slot, func, PCI_DEVICE_ID);
    uint8_t class_code = pci_read_byte(bus, slot, func, PCI_CLASS);
    uint8_t subclass = pci_read_byte(bus, slot, func, PCI_SUBCLASS);
    uint8_t prog_if = pci_read_byte(bus, slot, func, PCI_PROG_IF);
    uint8_t revision = pci_read_byte(bus, slot, func, PCI_REVISION_ID);
    
    // Allocate device struct
    pci_device_t* dev = (pci_device_t*)kmalloc(sizeof(pci_device_t));
    if (!dev) return; // Out of memory kernel panic
    
    dev->bus = bus;
    dev->slot = slot;
    dev->func = func;
    dev->vendor_id = vendor_id;
    dev->device_id = device_id;
    dev->class_code = class_code;
    dev->subclass = subclass;
    dev->prog_if = prog_if;
    dev->revision = revision;
    
    // Get Interrupt Routing
    dev->irq_pin = pci_read_byte(bus, slot, func, PCI_INTERRUPT_PIN);
    dev->irq_line = pci_read_byte(bus, slot, func, PCI_INTERRUPT_LINE);
    
    dev->driver = NULL;
    dev->next = NULL;
    
    pci_parse_bars(dev);
    
    // Add to Global Device Tree
    if (device_list_tail) {
        device_list_tail->next = dev;
    } else {
        device_list_head = dev;
    }
    device_list_tail = dev;
    
    total_devices_found++;
    
    // Print Discovery
    printf("  [PCI] Discovered: ");
    printf(pci_get_class_name(class_code, subclass));
    printf(" | Ven: ");
    print_hex(vendor_id); printf(" Dev: "); print_hex(device_id);
    printf(" | IRQ: "); char ibuf[4]; itoa(dev->irq_line, ibuf, 10); printf(ibuf);
    printf("\n");
    
    // Check if it's a PCI-to-PCI bridge, if so, recurse
    uint8_t header_type = pci_read_byte(bus, slot, func, PCI_HEADER_TYPE);
    if ((header_type & ~PCI_HEADER_TYPE_MFD) == PCI_HEADER_TYPE_BRIDGE) {
        uint8_t secondary_bus = pci_read_byte(bus, slot, func, 0x19);
        (void)secondary_bus;
        // Recursive scan omitted here for brevity, but would scan secondary_bus
    }
}

static void pci_check_device(uint8_t bus, uint8_t slot) {
    uint16_t vendor_id = pci_read_word(bus, slot, 0, PCI_VENDOR_ID);
    if (vendor_id == 0xFFFF) return; // Slot is empty
    
    pci_check_function(bus, slot, 0);
    
    uint8_t header_type = pci_read_byte(bus, slot, 0, PCI_HEADER_TYPE);
    if (header_type & PCI_HEADER_TYPE_MFD) {
        // Multi-function device, check functions 1-7
        for (uint8_t func = 1; func < 8; func++) {
            if (pci_read_word(bus, slot, func, PCI_VENDOR_ID) != 0xFFFF) {
                pci_check_function(bus, slot, func);
            }
        }
    }
}

void voltra_pci_init(void) {
    device_list_head = NULL;
    device_list_tail = NULL;
    total_devices_found = 0;
}

void pci_scan_bus() {
    uint8_t old_color = terminal_color;
    terminal_setcolor(vga_entry_color(VGA_COLOR_LIGHT_MAGENTA, VGA_COLOR_BLACK));
    printf("[VOLTRA-VDM] Enumerating PCI Bus Architecture...\n");
    terminal_setcolor(vga_entry_color(VGA_COLOR_LIGHT_CYAN, VGA_COLOR_BLACK));
    
    voltra_pci_init();

    // Scan the root bus (Bus 0)
    // In a system with multiple host controllers, we would scan multiple root buses
    for (uint32_t slot = 0; slot < 32; slot++) {
        pci_check_device(0, slot);
    }
    
    terminal_setcolor(vga_entry_color(VGA_COLOR_LIGHT_GREEN, VGA_COLOR_BLACK));
    printf("[VOLTRA-VDM] PCI Bus Scan Complete. ");
    char buf[10];
    itoa(total_devices_found, buf, 10);
    printf(buf);
    printf(" hardware nodes registered in Device Tree.\n");
    terminal_setcolor(old_color);
}

pci_device_t* pci_get_device(uint16_t vendor_id, uint16_t device_id) {
    pci_device_t* dev = device_list_head;
    while (dev) {
        if (dev->vendor_id == vendor_id && dev->device_id == device_id) return dev;
        dev = dev->next;
    }
    return NULL;
}

const char* pci_get_class_name(uint8_t class_code, uint8_t subclass) {
    if (class_code == 0x01) {
        if (subclass == 0x01) return "IDE Controller";
        if (subclass == 0x06) return "SATA Controller";
        if (subclass == 0x08) return "NVMe Controller";
        return "Mass Storage";
    }
    if (class_code == 0x02) {
        if (subclass == 0x00) return "Ethernet Controller";
        return "Network Controller";
    }
    if (class_code == 0x03) {
        if (subclass == 0x00) return "VGA Compatible Controller";
        if (subclass == 0x80) return "Display Controller";
        return "Display";
    }
    if (class_code == 0x04) return "Multimedia Controller";
    if (class_code == 0x06) return "Bridge Device";
    if (class_code == 0x0C) return "Serial Bus Controller (USB/Firewire)";
    if (class_code == 0x0D) return "Wireless Controller (Wi-Fi/BT)";
    if (class_code == 0x0E) return "Intelligent IO Controller";
    if (class_code == 0x07) return "Communication Controller";
    if (class_code == 0x08) return "Generic System Peripheral";
    if (class_code == 0x09) return "Input Device (Keyboard/Mouse/Touch)";
    if (class_code == 0x11) return "Processor";
    if (class_code == 0x12) return "Coprocessor";
    if (class_code == 0x13) return "Unclassified Device";
    return "Unknown Device";
}

// ----------------------------------------------------------------------------
// DRIVER BINDING HELPERS
// ----------------------------------------------------------------------------

pci_device_t* pci_find_device(uint16_t vendor_id, uint16_t device_id) {
    return pci_get_device(vendor_id, device_id);
}

pci_device_t* pci_find_class(uint8_t class_code, uint8_t subclass) {
    pci_device_t* dev = device_list_head;
    while (dev) {
        if (dev->class_code == class_code && dev->subclass == subclass) return dev;
        dev = dev->next;
    }
    return NULL;
}

void pci_enable_device(uint16_t vendor_id, uint16_t device_id) {
    pci_device_t* dev = pci_get_device(vendor_id, device_id);
    if (!dev) return;
    // Set the Command register's Memory Space Enable (bit 1) and Bus Master
    // Enable (bit 2) so the device can be DMA'd to and drive the bus.
    uint16_t command = pci_read_word(dev->bus, dev->slot, dev->func, PCI_COMMAND);
    command |= 0x06;
    pci_write_word(dev->bus, dev->slot, dev->func, PCI_COMMAND, command);
}

void pci_enable_bus_master(uint16_t vendor_id, uint16_t device_id) {
    pci_device_t* dev = pci_get_device(vendor_id, device_id);
    if (!dev) return;
    uint16_t command = pci_read_word(dev->bus, dev->slot, dev->func, PCI_COMMAND);
    command |= 0x04;
    pci_write_word(dev->bus, dev->slot, dev->func, PCI_COMMAND, command);
}

void pci_enable_interrupt(uint16_t vendor_id, uint16_t device_id) {
    pci_device_t* dev = pci_get_device(vendor_id, device_id);
    if (!dev) return;
    dev->irq_line = pci_read_byte(dev->bus, dev->slot, dev->func, PCI_INTERRUPT_LINE);
}

void* pci_map_bar(uint16_t vendor_id, uint16_t device_id, uint32_t bar_index) {
    pci_device_t* dev = pci_get_device(vendor_id, device_id);
    if (!dev || bar_index >= 6) return NULL;
    if (dev->bars[bar_index].address == 0) return NULL;
    return (void*)(uintptr_t)dev->bars[bar_index].address;
}

void pci_read_bar(uint16_t vendor_id, uint16_t device_id, uint32_t bar_index, void* buffer, uint32_t size) {
    void* bar = pci_map_bar(vendor_id, device_id, bar_index);
    if (!bar) return;
    volatile uint8_t* src = (volatile uint8_t*) bar;
    uint8_t* dst = (uint8_t*) buffer;
    for (uint32_t i = 0; i < size; i++) dst[i] = src[i];
}

void pci_write_bar(uint16_t vendor_id, uint16_t device_id, uint32_t bar_index, const void* buffer, uint32_t size) {
    void* bar = pci_map_bar(vendor_id, device_id, bar_index);
    if (!bar) return;
    volatile uint8_t* dst = (volatile uint8_t*) bar;
    const uint8_t* src = (const uint8_t*) buffer;
    for (uint32_t i = 0; i < size; i++) dst[i] = src[i];
}

void* pci_map_io_bar(uint16_t vendor_id, uint16_t device_id, uint32_t bar_index) {
    pci_device_t* dev = pci_get_device(vendor_id, device_id);
    if (!dev || bar_index >= 6) return NULL;
    if (dev->bars[bar_index].type != PCI_BAR_TYPE_IO) return NULL;
    return (void*)(uintptr_t)dev->bars[bar_index].address;
}

uint32_t pci_total_devices(void) { return total_devices_found; }

pci_device_t* pci_device_list(void) { return device_list_head; }

const char* pci_device_name(pci_device_t* dev) {
    if (!dev) return "NULL";
    return pci_get_class_name(dev->class_code, dev->subclass);
}

void pci_print_device_info(pci_device_t* dev) {
    if (!dev) return;
    char buf[16];
    printf("  Bus "); itoa(dev->bus, buf, 10);
    printf(":"); itoa(dev->slot, buf, 10);
    printf(":"); itoa(dev->func, buf, 10);
    printf("  "); printf(pci_get_class_name(dev->class_code, dev->subclass));
    printf("  Ven:"); print_hex(dev->vendor_id);
    printf("  Dev:"); print_hex(dev->device_id);
    printf("  IRQ:"); itoa(dev->irq_line, buf, 10);
    printf("\n");
}
