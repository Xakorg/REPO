/**
 * ============================================================================
 * VOLTRAPLAY KERNEL - SERIAL CONSOLE (COM1)
 * ============================================================================
 *
 * The 16550-compatible UART at the first serial port, driven in polling mode.
 * See include/serial.h for why this is not interrupt driven; this file is the
 * register-level implementation.
 *
 * REGISTER MAP
 *
 * The eight registers at the base port are indexed, not addressed: two of them
 * share an address and are selected by the divisor latch access bit (DLAB) in
 * the line control register. That aliasing is the source of most UART driver
 * bugs, so the offsets are named rather than written as bare numbers at the
 * call sites.
 *
 *   0x00  RBR (read)  / THR (write)   receiver buffer / transmitter holding
 *   0x01  IER (read/write)            interrupt enable  (DLAB=0)
 *   0x00  DLL (read/write)            divisor latch low (DLAB=1)
 *   0x01  DLM (read/write)            divisor latch high (DLAB=1)
 *   0x02  IIR (read)  / FCR (write)   interrupt identification / FIFO control
 *   0x03  LCR (read/write)            line control
 *   0x04  MCR (read/write)            modem control
 *   0x05  LSR (read)                  line status
 *   0x06  MSR (read)                  modem status
 *   0x07  SCR (read/write)            scratch
 *
 * ============================================================================
 */

#include "serial.h"

// ----------------------------------------------------------------------------
// PORT AND REGISTER DEFINITIONS
// ----------------------------------------------------------------------------

// COM1. The kernel uses the first serial port only; COM2 and the others are
// left alone because the BIOS may be shadowing them and a boot log written to
// the wrong port is worse than no log.
#define COM1_BASE 0x3F8

// Register offsets from the base port.
#define UART_DATA         0x00   // RBR when read, THR when written
#define UART_IER          0x01   // interrupt enable, or DLM when DLAB is set
#define UART_FCR          0x02   // FIFO control when written, IIR when read
#define UART_LCR          0x03   // line control
#define UART_MCR          0x04   // modem control
#define UART_LSR          0x05   // line status
#define UART_SCR          0x07   // scratch

// Line control register bits.
#define LCR_WORD_8BIT     0x03   // 8 data bits, one stop bit, no parity
#define LCR_DLAB          0x80   // divisor latch access

// FIFO control register bits.
#define FCR_ENABLE        0x01   // enable both FIFOs
#define FCR_CLEAR_RX      0x02   // clear the receive FIFO
#define FCR_CLEAR_TX      0x04   // clear the transmit FIFO
#define FCR_TRIGGER_14    0xC0   // interrupt when 14 bytes are queued

// Modem control register bits.
#define MCR_RTS           0x02   // request to send
#define MCR_DTR           0x01   // data terminal ready
#define MCR_OUT2          0x08   // required for interrupts to reach the PIC
#define MCR_LOOPBACK      0x10   // loop transmitted data back to the receiver

// Line status register bits.
#define LSR_DATA_READY    0x01   // a received byte is waiting
#define LSR_TX_EMPTY      0x20   // the transmitter holding register is empty
#define LSR_TX_IDLE       0x40   // the transmitter is completely idle

// Divisor for 38400 baud from a 1.8432 MHz crystal: 1843200 / (16 * 38400) = 3.
// The kernel picks 38400 rather than 115200 because every terminal and every
// virtual machine emulates it, and because a boot log does not need bandwidth.
#define BAUD_DIVISOR_38400 3

// A supervisor for the diagnostic self-test. If the UART is absent, the status
// register reads back as 0xFF on most machines and bit 5 looks permanently set,
// so the transmit path would spin only once and return. The count only matters
// for a wedged chip; it bounds the wait rather than trusting it.
#define TX_SPIN_LIMIT 1000000u

// ----------------------------------------------------------------------------
// STATE
// ----------------------------------------------------------------------------

// Set once serial_init has programmed a UART that answered its own loopback.
// Every public write checks it, so a machine without a serial port runs the
// same code paths and simply discards the bytes.
static bool uart_available = false;

// ----------------------------------------------------------------------------
// LOW-LEVEL REGISTER ACCESS
// ----------------------------------------------------------------------------

static void uart_write(uint16_t offset, uint8_t value) {
    outb((uint16_t)(COM1_BASE + offset), value);
}

static uint8_t uart_read(uint16_t offset) {
    return inb((uint16_t)(COM1_BASE + offset));
}

// Spin until the transmit holding register is empty, or until the bounded
// count expires. Bounded rather than forever: a wedged UART must not hang the
// boot, and losing a log line is an acceptable price for a kernel that reaches
// its shell.
static void uart_wait_for_tx(void) {
    for (uint32_t spins = 0; spins < TX_SPIN_LIMIT; spins++) {
        if (uart_read(UART_LSR) & LSR_TX_EMPTY) {
            return;
        }
    }
}

// ----------------------------------------------------------------------------
// INITIALISATION
// ----------------------------------------------------------------------------

bool serial_init(void) {
    // Disable interrupts. The driver polls; leaving the UART's interrupt enable
    // register armed would ask the PIC for lines nothing handles.
    uart_write(UART_IER, 0x00);

    // Enter divisor-latch mode so the two rate registers at 0x00 and 0x01 can
    // be programmed. Without DLAB those writes would land in the transmit
    // holding register and the interrupt enable register instead.
    uart_write(UART_LCR, LCR_DLAB);
    uart_write(UART_DATA, BAUD_DIVISOR_38400 & 0xFF);          // divisor low
    uart_write(UART_IER, (BAUD_DIVISOR_38400 >> 8) & 0xFF);    // divisor high

    // Leave divisor-latch mode and set the frame: 8 data bits, one stop bit,
    // no parity. This is the only frame the kernel ever uses.
    uart_write(UART_LCR, LCR_WORD_8BIT);

    // Bring the FIFOs up and flush whatever the firmware left in them. A stale
    // byte in the receive FIFO is not read by this driver, but a stale byte in
    // the transmit FIFO would arrive before the kernel's first banner.
    uart_write(UART_FCR, FCR_ENABLE | FCR_CLEAR_RX | FCR_CLEAR_TX | FCR_TRIGGER_14);

    // Loopback self-test. The byte written to the transmitter comes straight
    // back through the receiver, so a chip that answers proves the whole data
    // path is wired up. A read of 0xFF is the signature of an absent port on a
    // bus held high, which is exactly the case this test exists to catch.
    uart_write(UART_MCR, MCR_OUT2 | MCR_LOOPBACK);
    uart_write(UART_DATA, 0xAE);
    const uint8_t echoed = uart_read(UART_DATA);

    // Return to normal operation whatever the test found, so a chip that is
    // present but failed the test does not sit in loopback driving its own
    // receiver.
    uart_write(UART_MCR, MCR_RTS | MCR_DTR | MCR_OUT2);

    uart_available = (echoed == 0xAE);
    return uart_available;
}

bool serial_is_available(void) {
    return uart_available;
}

// ----------------------------------------------------------------------------
// OUTPUT
// ----------------------------------------------------------------------------

void serial_putc(char c) {
    if (!uart_available) {
        return;
    }
    uart_wait_for_tx();
    uart_write(UART_DATA, (uint8_t)c);
}

void serial_write(const char* data, size_t length) {
    if (!uart_available || data == 0) {
        return;
    }
    for (size_t i = 0; i < length; i++) {
        uart_wait_for_tx();
        uart_write(UART_DATA, (uint8_t)data[i]);
    }
}

void serial_puts(const char* text) {
    if (!uart_available || text == 0) {
        return;
    }
    while (*text) {
        uart_wait_for_tx();
        uart_write(UART_DATA, (uint8_t)*text++);
    }
}

void serial_write_line(const char* text) {
    if (!uart_available) {
        return;
    }
    serial_puts(text);
    uart_wait_for_tx();
    uart_write(UART_DATA, (uint8_t)'\r');
    uart_wait_for_tx();
    uart_write(UART_DATA, (uint8_t)'\n');
}

// ----------------------------------------------------------------------------
// INPUT
// ----------------------------------------------------------------------------

bool serial_rx_ready(void) {
    if (!uart_available) {
        return false;
    }
    return (uart_read(UART_LSR) & LSR_DATA_READY) != 0;
}

char serial_getc(void) {
    if (!serial_rx_ready()) {
        return '\0';
    }
    return (char)uart_read(UART_DATA);
}
