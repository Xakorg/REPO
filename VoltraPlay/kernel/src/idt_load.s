/* ==========================================================================
 * VOLTRAPLAY KERNEL - IDT LOAD
 * ==========================================================================
 *
 * LIDT takes a memory operand that is a 6-byte pseudo-descriptor: a 16-bit
 * limit followed by a 32-bit base. GAS cannot express a 16-bit load into
 * memory without an explicit size prefix on a memory operand, which is exactly
 * what is needed here and exactly what is awkward in inline assembly. The
 * dedicated function keeps the instruction readable.
 *
 * There is no reason this could not be inline. It is a separate function
 * because the pseudo-descriptor is a stack local with a deliberately odd
 * size, and building that as an inline-asm constraint is where the bugs live:
 * a stack slot of the wrong width or alignment produces a table that loads
 * without complaint and delivers interrupts to the wrong handler.
 * ========================================================================== */

.section .text
.global idt_load

/* --------------------------------------------------------------------------
 * void idt_load(void)
 *
 * Loads the IDT pseudo-descriptor that idt.c wrote into idt_ptr.
 *
 * Interrupts are NOT disabled here. The caller is responsible for ordering:
 * the table is populated before this is called, so an interrupt arriving
 * immediately afterwards finds a valid gate. Wrapping this in a CLI/STI pair
 * would silently re-enable interrupts that the caller had deliberately
 * masked, which during boot is a bug rather than a convenience.
 * -------------------------------------------------------------------------- */
idt_load:
    lidt    idt_ptr
    ret

/* Provided by src/idt.c. Named idt_ptr, not idt_descriptor: idt.c keeps it as a
 * raw six-byte array rather than a struct, because LIDT's pseudo-descriptor is
 * a 16-bit limit followed by a 32-bit base and expressing that as a C struct
 * needs a packed 16-bit field to stop the compiler padding it to eight bytes.
 * The array sidesteps the packing question entirely at the cost of losing named
 * fields. */
.extern idt_ptr

/* The stack is data, not code. */


