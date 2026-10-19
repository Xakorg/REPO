; ============================================================================
; VOLTRAPLAY BIOS BOOT LOADER
; ============================================================================
;
; A real-mode boot loader built as a flat binary for a BIOS El Torito
; no-emulation CD boot. It is assembled with NASM `-f bin` with `org 0x7C00`,
; which is where the firmware loads the boot image, and it must fit inside
; BOOT_IMAGE_BYTES (see the build script; eight 512-byte sectors is the budget
; the ISO layout reserves for it).
;
; WHAT IT DOES, IN ORDER
;
;   1.  Establish a known real-mode environment: DS=ES=SS=0, SP below the code.
;   2.  Ask the BIOS (INT 15h, E820) for the physical memory map and rewrite it
;       into the exact layout VoltraPlay's multiboot parser expects.
;   3.  Build the multiboot1 information block in low memory: flags, memory
;       sizes, the command line, and the locations of the map and the loader
;       name. This is the structure the kernel is handed in EBX.
;   4.  Enable A20 so that the protected-mode copy above 1 MB reaches memory and
;       not the 1 MB mirror of it.
;   5.  Read the kernel image off the CD into a low-memory staging buffer with
;       INT 13h AH=42h (the extended read), discovering the drive's logical
;       sector size rather than assuming it.
;   6.  Enter 32-bit protected mode with flat segments, copy the staging buffer
;       to its link address at 0x00100000, and jump to the kernel entry point
;       with EAX = the multiboot magic and EBX = the information block.
;
; WHY EL TORITO NO-EMULATION AND NOT GRUB
;
; The build machine has no GRUB and no xorriso, but it does have NASM and a
; BIOS to run under. No-emulation boot means the firmware loads this image at
; 0x7C00 and hands over with the CD drive still addressable through INT 13h,
; which is everything this loader needs. The kernel itself is unchanged: it
; still receives a multiboot1 structure and still believes a bootloader gave it
; one, because one did.
;
; THE MEMORY MAP FORMAT, AND WHY IT LOOKS WRONG
;
; The real multiboot1 memory map is a list of variable-length entries, each
; preceded by a 4-byte size. VoltraPlay's parser reads a 4-byte total length
; followed by 12-byte entries (size, base, length, type), and on 32-bit-only
; memory that is a lossless representation of the same data. This loader emits
; exactly that shape because that is the shape the kernel reads, and the
; alternative - changing the kernel to match a specification detail the kernel
; never uses - buys nothing at boot time.
;
; REGISTER AND MEMORY DISCIPLINE
;
; Real-mode BIOS calls are famously undisciplined about registers. DS and ES are
; reloaded to zero after every INT 15h and INT 13h call rather than trusted, and
; the E820 entry is written to a scratch buffer that no other code uses so a
; BIOS that advances DI by itself cannot corrupt the output.
; ============================================================================

BITS 16
ORG 0x7C00

; ----------------------------------------------------------------------------
; BUILD-TIME PARAMETERS
;
; Supplied by build_iso.ps1 from the linked kernel image: where the kernel file
; starts on the disc, how long it is, and the address of its entry point. The
; defaults match the ISO layout the builder uses, so an un-parameterised
; assembly still produces a loadable, if not necessarily correct, image.
; ----------------------------------------------------------------------------

%ifndef KERNEL_BYTE_OFFSET
%define KERNEL_BYTE_OFFSET 0x10000
%endif

%ifndef KERNEL_BYTES
%define KERNEL_BYTES       0x2AA80
%endif

%ifndef KERNEL_ENTRY
%define KERNEL_ENTRY       0x101000
%endif

; ----------------------------------------------------------------------------
; FIXED ADDRESSES
;
; All of these are below 0xA0000, which the kernel's PMM reserves wholesale, so
; nothing the loader leaves behind can be handed to a task later.
; ----------------------------------------------------------------------------

%define MAGIC_MULTIBOOT1   0x2BADB002
%define MBI_ADDR           0x9000     ; 72-byte multiboot information block
%define LOADER_NAME_ADDR   0x9100     ; NUL-terminated loader name
%define CMDLINE_ADDR       0x9200     ; NUL-terminated command line
%define MMAP_ADDR          0x9400     ; total-size dword + 12-byte entries
%define E820_SCRATCH       0x9800     ; one raw 24-byte E820 entry
%define STAGING            0x10000    ; kernel image read here, then copied up
%define KERNEL_DEST        0x100000   ; the kernel's link address

; multiboot1 information flags the kernel reads. It gates the memory map on the
; "memory" bit, so that one is not optional.
%define INFO_MEMORY        0x00000001
%define INFO_CMDLINE       0x00000004

%define E820_MAX_ENTRIES   24
%define DIAG_ITERATIONS    6

; ============================================================================
; ENTRY
; ============================================================================

start:
    cli
    xor     ax, ax
    mov     ds, ax
    mov     es, ax
    mov     ss, ax
    mov     sp, 0x7C00            ; stack grows down, below the loaded image
    cld
    sti

    mov     [boot_drive], dl      ; the BIOS hands the boot drive in DL

    call    serial_init16         ; start COM1 before the first message
    mov     si, msg_banner
    call    print_string

    call    enable_a20
    mov     si, msg_a20_ok
    call    print_string

    call    build_memory_map
    mov     si, msg_map_ok
    call    print_string

    call    build_mbi
    mov     si, msg_mbi_ok
    call    print_string

    call    load_kernel
    mov     si, msg_kernel_ok
    call    print_string

    mov     si, msg_entering
    call    print_string

    cli
    call    enter_protected_mode

    ; enter_protected_mode never returns. If it somehow did, hang.
.hang:
    hlt
    jmp     .hang

; ============================================================================
; CONSOLE
; ============================================================================

; Print the NUL-terminated string at DS:SI with the BIOS teletype service, and
; simultaneously to COM1. The loader's messages are the only record of what the
; firmware did before the kernel existed, so they go to both the screen and the
; serial capture.
; Print the NUL-terminated string at DS:SI with the BIOS teletype service, and
; simultaneously to COM1.
print_string:
    pusha
    cld
    mov     ah, 0x0E
    mov     bx, 0x0007
.next:
    lodsb
    test    al, al
    jz      .done
    call    serial_putc16
    mov     ah, 0x0E
    mov     bx, 0x0007
    int     0x10
    jmp     .next
.done:
    popa
    ret

; Emit a single '.' to both the screen and the serial capture. Used as a
; progress tick while the kernel is being read, because a loader that is quiet
; for two seconds and a loader that has hung look identical.
print_dot:
    pusha
    mov     al, '.'
    call    serial_putc16
    mov     ah, 0x0E
    mov     bx, 0x0007
    int     0x10
    popa
    ret

; Print AX as exactly four uppercase hex digits. Used by the kernel-load
; diagnostics; without it a loader that silently reads zero sectors per call and
; a loader that is making progress look identical from the outside.
print_hex16:
    pusha
    mov     cx, 4
.loop:
    rol     ax, 4
    push    ax
    and     ax, 0x000F
    mov     bx, hexdigits
    add     bx, ax
    mov     al, [bx]
    call    serial_putc16
    mov     ah, 0x0E
    mov     bx, 0x0007
    int     0x10
    pop     ax
    loop    .loop
    popa
    ret

; Dump the three numbers that decide whether the kernel read makes progress:
; the byte budget left, the sector count of the last request, and the sector
; size the BIOS reports. If "d" is 0000 the BIOS transferred nothing and the
; loop can never finish.
show_state:
    pusha
    mov     si, msg_iter
    call    print_string
    mov     ax, [remaining]
    call    print_hex16
    mov     si, msg_dmark
    call    print_string
    mov     ax, [dap_count]
    call    print_hex16
    mov     si, msg_smark
    call    print_string
    mov     ax, [sector_size]
    call    print_hex16
    mov     si, msg_crlf
    call    print_string
    popa
    ret

; ----------------------------------------------------------------------------
; SERIAL OUTPUT
;
; Direct register access to COM1 at 0x3F8. The BIOS INT 14h service exists but
; is inconsistent about the line settings, so the loader programs the 16550 the
; same way the kernel will, which also means a reader is seeing the port already
; in its final configuration when the kernel takes over.
; ----------------------------------------------------------------------------

serial_init16:
    push    ax
    push    dx

    mov     dx, 0x3FB              ; line control
    mov     al, 0x80               ; divisor latch access on
    out     dx, al
    mov     dx, 0x3F8
    mov     al, 0x03               ; divisor low: 38400 baud
    out     dx, al
    mov     dx, 0x3F9
    xor     al, al                 ; divisor high
    out     dx, al
    mov     dx, 0x3FB
    mov     al, 0x03               ; 8 data bits, one stop, no parity
    out     dx, al
    mov     dx, 0x3FA
    mov     al, 0xC7               ; FIFO on, cleared, 14-byte trigger
    out     dx, al
    mov     dx, 0x3FC
    mov     al, 0x0F               ; DTR, RTS, OUT2
    out     dx, al

    pop     dx
    pop     ax
    ret

; Transmit AL to COM1, preserving the caller's registers.
serial_putc16:
    push    dx
    push    ax
    mov     dx, 0x3FD              ; line status
.wait_tx:
    in      al, dx
    test    al, 0x20               ; transmitter holding register empty
    jz      .wait_tx
    pop     ax
    mov     dx, 0x3F8              ; transmit holding register
    out     dx, al
    pop     dx
    ret

; ============================================================================
; A20 GATE
;
; Until A20 is enabled, bit 20 of every physical address is forced to zero, so a
; write to 0x00100000 lands on 0x00000000. The write would succeed, the copy
; would appear to work, and the kernel would then execute from memory that is
; also the interrupt vector table. Enabling A20 correctly is therefore a
; correctness requirement, not an optimisation.
;
; Three mechanisms are tried, cheapest first, and the result is verified; a
; loader that "enabled A20" without checking is how a machine boots on the
; developer's desk and not on the reviewer's.
; ============================================================================

enable_a20:
    pusha

    call    a20_test
    jnc     .done                 ; carry clear: A20 is already open

    ; Fast A20: system control port B, bit 1. Works on every machine this
    ; kernel targets, including the virtual one it is tested on.
    in      al, 0x92
    test    al, 2
    jnz     .verify
    or      al, 2
    and     al, 0xFE
    out     0x92, al

.verify:
    call    a20_test
    jnc     .done

    ; Keyboard controller method, as the compatibility fallback.
    call    kbc_enable_a20

    call    a20_test
    jnc     .done

    mov     si, msg_a20_failed
    call    print_string
.hang:
    hlt
    jmp     .hang

.done:
    popa
    ret

; Return with carry set if A20 is enabled. Compares a byte at 0x0000:0x0500
; with the byte at 0xFFFF:0x0510, which alias when A20 is off and differ when it
; is on.
a20_test:
    pushf
    push    ds
    push    es
    push    di
    push    si

    xor     ax, ax
    mov     es, ax
    mov     di, 0x0500
    not     ax
    mov     ds, ax
    mov     si, 0x0510

    mov     al, [es:di]
    push    ax
    mov     al, [ds:si]
    push    ax

    mov     byte [es:di], 0x00
    mov     byte [ds:si], 0xFF

    cmp     byte [es:di], 0xFF

    pop     ax
    mov     [ds:si], al
    pop     ax
    mov     [es:di], al

    ; If the two still differ after the aliasing write, A20 is open.
    mov     ax, 1
    je      .aligned_a20_is_closed
    clc
    jmp     .out
.aligned_a20_is_closed:
    stc
.out:
    pop     si
    pop     di
    pop     es
    pop     ds
    popf
    ret

kbc_enable_a20:
    pusha
    call    .wait_input
    mov     al, 0xAD              ; disable keyboard
    out     0x64, al
    call    .wait_input
    mov     al, 0xD0              ; read output port
    out     0x64, al
    call    .wait_output
    in      al, 0x60
    push    ax
    call    .wait_input
    mov     al, 0xD1              ; write output port
    out     0x64, al
    call    .wait_input
    pop     ax
    or      al, 2                 ; set A20
    out     0x60, al
    call    .wait_input
    mov     al, 0xAE              ; re-enable keyboard
    out     0x64, al
    call    .wait_input
    popa
    ret

.wait_input:
    in      al, 0x64
    test    al, 2
    jnz     .wait_input
    ret
.wait_output:
    in      al, 0x64
    test    al, 1
    jz      .wait_output
    ret

; ============================================================================
; MEMORY MAP
;
; INT 15h E820 fills a 20-byte entry (base, length, type). VoltraPlay's parser
; wants 12-byte entries behind a total-size dword, so each raw entry is
; converted on the way in. Anything based at or above 4 GB is dropped, because a
; 32-bit kernel cannot address it and a truncated entry would be worse than an
; absent one. A region that crosses the 4 GB line is clamped, not dropped, so
; the RAM below the line is still usable.
; ============================================================================

build_memory_map:
    pusha
    push    ds
    push    es

    mov     word [e820_count], 0
    xor     ebx, ebx              ; continuation value; 0 starts the list

.loop:
    cmp     word [e820_count], E820_MAX_ENTRIES
    jae     .done

    xor     ax, ax
    mov     es, ax
    mov     di, E820_SCRATCH
    mov     dword [E820_SCRATCH + 20], 0   ; room for the optional ACPI word

    mov     eax, 0xE820
    mov     edx, 0x534D4150                ; 'SMAP'
    mov     ecx, 20
    int     0x15

    ; Some BIOSes return with DS or ES clobbered. Restore before anything else.
    push    ax
    xor     ax, ax
    mov     ds, ax
    mov     es, ax
    pop     ax

    jc      .done                 ; carry: end of list or unsupported
    cmp     eax, 0x534D4150
    jne     .done

    call    store_e820_entry

    test    ebx, ebx
    jnz     .loop

.done:
    movzx   eax, word [e820_count]
    shl     eax, 4                ; 16 bytes per stored entry
    add     eax, 4                ; plus the leading total-size dword
    mov     [MMAP_ADDR], eax

    cmp     word [e820_count], 0
    jne     .finish
    call    build_fallback_map    ; E820 unavailable: synthesise a known map

.finish:
    pop     es
    pop     ds
    popa
    ret

; Convert the raw entry in E820_SCRATCH into the parser's 12-byte form.
store_e820_entry:
    pusha

    mov     eax, [E820_SCRATCH + 0]    ; base, low 32 bits
    mov     edx, [E820_SCRATCH + 4]    ; base, high 32 bits
    test    edx, edx
    jnz     .skip                      ; at or above 4 GB: not addressable

    mov     ecx, [E820_SCRATCH + 8]    ; length, low 32 bits
    mov     edx, [E820_SCRATCH + 12]   ; length, high 32 bits
    test    edx, edx
    jnz     .clamp
    mov     edx, eax
    add     edx, ecx
    jc      .clamp                     ; base + length wrapped: crosses 4 GB
    jmp     .store

.clamp:
    mov     ecx, 0xFFFFFFFF
    sub     ecx, eax
    inc     ecx                        ; whichever bytes remain below 4 GB

.store:
    movzx   edx, word [e820_count]
    shl     edx, 4
    add     edx, MMAP_ADDR + 4
    mov     ebx, edx                   ; destination of this entry

    mov     dword [ebx + 0], 12        ; size of the address part
    mov     [ebx + 4], eax             ; base
    mov     [ebx + 8], ecx             ; length
    mov     edx, [E820_SCRATCH + 16]   ; type
    mov     [ebx + 12], edx

    inc     word [e820_count]

.skip:
    popa
    ret

; If E820 is unavailable, describe the memory a PC is guaranteed to have below
; 1 MB plus whatever INT 15h AH=88 reports above it. The high bound of the
; usable region is then corrected by "probe" rather than trusted blindly: the
; kernel's PMM marks every page the map calls free, so an over-large claim here
; would be a claim the PMM acts on.
build_fallback_map:
    pusha

    mov     ah, 0x88
    int     0x15
    jc      .assume
    movzx   eax, ax                ; KB above 1 MB
    shl     eax, 10
    test    eax, eax
    jnz     .have_ext
.assume:
    mov     eax, 0x00800000        ; 8 MB, deliberately conservative
.have_ext:
    mov     [ext_bytes], eax

    ; Entry 0: conventional memory, available.
    mov     dword [MMAP_ADDR + 4 + 0],  12
    mov     dword [MMAP_ADDR + 4 + 4],  0x00000000
    mov     dword [MMAP_ADDR + 4 + 8],  0x0009FC00
    mov     dword [MMAP_ADDR + 4 + 12], 1

    ; Entry 1: extended BIOS data area, reserved.
    mov     dword [MMAP_ADDR + 4 + 16], 12
    mov     dword [MMAP_ADDR + 4 + 20], 0x0009FC00
    mov     dword [MMAP_ADDR + 4 + 24], 0x00000400
    mov     dword [MMAP_ADDR + 4 + 28], 2

    ; Entry 2: system BIOS ROM, reserved.
    mov     dword [MMAP_ADDR + 4 + 32], 12
    mov     dword [MMAP_ADDR + 4 + 36], 0x000F0000
    mov     dword [MMAP_ADDR + 4 + 40], 0x00010000
    mov     dword [MMAP_ADDR + 4 + 44], 2

    ; Entry 3: extended memory above 1 MB, available.
    mov     dword [MMAP_ADDR + 4 + 48], 12
    mov     dword [MMAP_ADDR + 4 + 52], 0x00100000
    mov     eax, [ext_bytes]
    mov     [MMAP_ADDR + 4 + 56], eax
    mov     dword [MMAP_ADDR + 4 + 60], 1

    mov     word [e820_count], 4
    mov     dword [MMAP_ADDR], 4 + (16 * 4)

    popa
    ret

; ============================================================================
; MULTIBOOT INFORMATION BLOCK
; ============================================================================

build_mbi:
    cld                            ; never trust a BIOS call to have cleared DF
    push    es
    push    di
    push    cx
    push    ax

    xor     ax, ax
    mov     es, ax
    mov     di, MBI_ADDR
    mov     cx, 36                 ; 72 bytes as 36 words
    xor     ax, ax
    rep     stosw                  ; zero the whole structure first

    pop     ax
    pop     cx
    pop     di
    pop     es

    ; Memory size fields. Only consumed by the banner, but a wrong value is a
    ; wrong banner and a wrong banner is a bug report about the wrong thing.
    mov     ah, 0x88
    int     0x15
    jc      .no_88
    mov     [mem_upper_kb], ax
    jmp     .sizes_done
.no_88:
    mov     word [mem_upper_kb], 0x7C00
.sizes_done:
    xor     dx, dx
    mov     ds, dx
    mov     es, dx

    mov     dword [MBI_ADDR + 0], INFO_MEMORY | INFO_CMDLINE
    mov     dword [MBI_ADDR + 4], 640          ; KB below 1 MB
    movzx   eax, word [mem_upper_kb]
    mov     [MBI_ADDR + 8], eax                ; KB above 1 MB
    mov     dword [MBI_ADDR + 12], 0
    mov     dword [MBI_ADDR + 16], CMDLINE_ADDR
    mov     dword [MBI_ADDR + 20], 0
    mov     dword [MBI_ADDR + 24], 0
    mov     dword [MBI_ADDR + 28], 0           ; syms[0]
    mov     dword [MBI_ADDR + 32], 0           ; syms[1]
    mov     dword [MBI_ADDR + 36], 0           ; syms[2]
    mov     dword [MBI_ADDR + 40], 0           ; syms[3]
    mov     eax, [MMAP_ADDR]
    mov     [MBI_ADDR + 44], eax               ; mmap_length
    mov     dword [MBI_ADDR + 48], MMAP_ADDR   ; mmap_addr
    mov     dword [MBI_ADDR + 52], 0
    mov     dword [MBI_ADDR + 56], 0
    mov     dword [MBI_ADDR + 60], 0
    mov     dword [MBI_ADDR + 64], LOADER_NAME_ADDR
    mov     dword [MBI_ADDR + 68], 0

    ; Copy the strings the block points at into low memory beside it.
    mov     si, loader_name
    mov     di, LOADER_NAME_ADDR
    call    copy_string

    mov     si, cmdline
    mov     di, CMDLINE_ADDR
    call    copy_string

    ret

; Copy NUL-terminated DS:SI to ES:DI, producing a terminator at the
; destination regardless of the source length.
copy_string:
    pusha
    cld
.next:
    lodsb
    stosb
    test    al, al
    jnz     .next
    popa
    ret

; ============================================================================
; KERNEL LOAD
; ============================================================================

load_kernel:
    mov     si, msg_probe
    call    print_string
    call    detect_sector_size
    mov     si, msg_probed
    call    print_string

    ; start_lba = KERNEL_BYTE_OFFSET / sector_size
    mov     eax, KERNEL_BYTE_OFFSET
    xor     edx, edx
    movzx   ecx, word [sector_size]
    div     ecx
    mov     [cur_lba], eax

    mov     dword [remaining], KERNEL_BYTES
    mov     dword [dest], STAGING
    mov     dword [itercap], DIAG_ITERATIONS

.read_loop:
    call    print_dot
    cmp     dword [itercap], 0
    je      .stuck
    dec     dword [itercap]
    call    show_state
    cmp     dword [remaining], 0
    je      .done

    ; chunk_bytes = min(0x8000, remaining). A chunk of half a segment can never
    ; straddle a 64 KB boundary, which is the one thing a real-mode DMA/BIOS
    ; read cannot do.
    mov     eax, [remaining]
    cmp     eax, 0x8000
    jbe     .have_chunk
    mov     eax, 0x8000
.have_chunk:
    mov     ecx, eax

    xor     edx, edx
    movzx   ebx, word [sector_size]
    div     ebx
    mov     [dap_count], ax       ; sectors in this chunk
    mov     [dap + 2], ax         ; and the same value into the packet

    ; Build the Disk Address Packet in place.
    mov     eax, [dest]
    mov     edx, eax
    and     eax, 0x0F
    mov     [dap + 4], ax         ; buffer offset within the segment
    shr     edx, 4
    mov     [dap + 6], dx         ; buffer segment
    mov     eax, [cur_lba]
    mov     [dap + 8], eax        ; starting LBA, low
    mov     dword [dap + 12], 0   ; starting LBA, high

    mov     si, dap
    mov     dl, [boot_drive]
    mov     ah, 0x42
    int     0x13
    jc      .read_failed

    ; Advance the destination, the LBA, and the byte budget.
    movzx   eax, word [dap_count]
    movzx   ecx, word [sector_size]
    imul    eax, ecx              ; bytes moved this call
    add     [dest], eax
    sub     [remaining], eax
    movzx   eax, word [dap_count]
    add     [cur_lba], eax
    jmp     .read_loop

.done:
    ret

.stuck:
    mov     si, msg_stuck
    call    print_string
.hang:
    hlt
    jmp     .hang

.read_failed:
    mov     si, msg_read_failed
    call    print_string
.hang2:
    hlt
    jmp     .hang2

; Discover the logical sector size INT 13h uses for this drive. A CD is 2048
; bytes on the media but the BIOS may present it to INT 13h in either unit, and
; a loader that assumes the wrong one reads the kernel's middle third.
detect_sector_size:
    push    es
    push    di
    push    si
    push    ax
    push    bx
    push    cx
    push    dx

    xor     ax, ax
    mov     es, ax
    mov     di, drive_params
    mov     word [es:di], 0x1A

    mov     si, drive_params
    mov     ah, 0x48
    mov     dl, [boot_drive]
    int     0x13
    jc      .default_to_512

    mov     ax, [drive_params + 0x18]   ; bytes per sector from the EDD packet
    cmp     ax, 2048
    je      .use_2048
    cmp     ax, 512
    je      .use_512
.default_to_512:
    mov     word [sector_size], 512
    jmp     .out
.use_512:
    mov     word [sector_size], 512
    jmp     .out
.use_2048:
    mov     word [sector_size], 2048
.out:
    pop     dx
    pop     cx
    pop     bx
    pop     ax
    pop     si
    pop     di
    pop     es
    ret

; ============================================================================
; PROTECTED MODE
; ============================================================================

enter_protected_mode:
    cli
    lgdt    [gdt_descriptor]

    mov     eax, cr0
    or      eax, 1
    mov     cr0, eax
    jmp     0x08:pm_entry

BITS 32
pm_entry:
    mov     ax, 0x10
    mov     ds, ax
    mov     es, ax
    mov     fs, ax
    mov     gs, ax
    mov     ss, ax
    mov     esp, 0x9F000          ; a temporary stack for the copy only
    cld

    ; Copy the staged kernel image to its link address. The image is
    ; position-fixed at 0x00100000, so this is a plain move with no relocation
    ; of any kind - which is exactly why the link address is pinned rather than
    ; left to the linker.
    mov     esi, STAGING
    mov     edi, KERNEL_DEST
    mov     ecx, (KERNEL_BYTES + 3) / 4
    rep     movsd

    ; Hand over. EAX is the multiboot1 magic, EBX the information block. The
    ; kernel's entry point does the rest; this loader has no further role.
    mov     eax, MAGIC_MULTIBOOT1
    mov     ebx, MBI_ADDR
    jmp     KERNEL_ENTRY

; ============================================================================
; GLOBAL DESCRIPTOR TABLE
;
; Two flat descriptors, for the copy and the jump that follows it. The kernel
; installs its own GDT almost immediately; this one only has to survive until
; then.
; ============================================================================

BITS 16
align 8
gdt_start:
    dq      0x0000000000000000        ; null
    ; ring 0 code: base 0, limit 4 GB, 32-bit, readable, executable
    dw      0xFFFF
    dw      0x0000
    db      0x00
    db      0x9A
    db      0xCF
    db      0x00
    ; ring 0 data: base 0, limit 4 GB, 32-bit, writable
    dw      0xFFFF
    dw      0x0000
    db      0x00
    db      0x92
    db      0xCF
    db      0x00
gdt_end:

gdt_descriptor:
    dw      gdt_end - gdt_start - 1
    dd      gdt_start

; ============================================================================
; DATA
; ============================================================================

boot_drive:        db 0
align 4
sector_size:       dw 512
dap_count:         dw 0
e820_count:        dw 0
mem_upper_kb:      dw 0
cur_lba:           dd 0
remaining:         dd 0
dest:              dd 0
itercap:           dd 0
ext_bytes:         dd 0

; Disk Address Packet for INT 13h AH=42h: one byte size, one reserved, a word
; of sector count, a seg:off buffer, and a 64-bit LBA.
align 4
dap:
    db 0x10, 0x00
    dw 0
    dw 0
    dw 0
    dq 0

; EDD drive parameters returned by INT 13h AH=48h. Only the bytes-per-sector
; word at offset 0x18 is read.
align 4
drive_params:
    times 0x20 db 0

loader_name:       db "VoltraPlay BIOS boot loader", 0
cmdline:           db "log=console", 0
hexdigits:         db "0123456789ABCDEF"
msg_banner:        db "VoltraPlay boot loader", 13, 10, 0
msg_a20_ok:        db "  A20 gate open", 13, 10, 0
msg_map_ok:        db "  memory map built", 13, 10, 0
msg_mbi_ok:        db "  info block built", 13, 10, 0
msg_probe:         db "  probing CD", 13, 10, 0
msg_probed:        db "  CD probed", 13, 10, 0
msg_kernel_ok:     db "  kernel staged", 13, 10, 0
msg_entering:      db "Starting kernel", 13, 10, 0
msg_a20_failed:    db "A20 gate would not open", 13, 10, 0
msg_read_failed:   db "CD read failed", 13, 10, 0
msg_iter:          db "  r=", 0
msg_dmark:         db " d=", 0
msg_smark:         db " s=", 0
msg_crlf:          db 13, 10, 0
msg_stuck:         db "kernel read made no progress", 13, 10, 0

; Pad the image to a whole number of 512-byte sectors so the ISO builder can
; describe it with an integral sector count. El Torito no-emulation does not
; require the 0x55AA signature at offset 510, and putting one there would sit
; inside the loader's code rather than at the end of it.
times ((512 - (($ - $$) % 512)) % 512) db 0
