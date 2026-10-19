# ===========================================================================
# VOLTRAPLAY KERNEL BUILD
# ===========================================================================
#
# Freestanding 32-bit x86 kernel. No operating system underneath it, no libc,
# no kernel headers borrowed from anywhere. The compiler is a stock GCC and
# the linker is a stock binutils; everything that makes this a kernel comes
# from the flags below and from boot/boot.S.
#
# WHY -m32 AND NOT A CROSS COMPILER
# The target is i386, and a native x86-64 GCC can produce i386 code with
# -m32. In MSYS2 that is the "mingw32" environment, whose GCC is already a
# 32-bit toolchain. This matters because it means there is one compiler to
# install instead of a host compiler plus a cross compiler, and it means the
# kernel and the userspace tools built against it agree on the ABI.
#
# HOW TO BUILD ON WINDOWS
#   Open "MSYS2 MINGW32" (32-bit, not MINGW64) and run:
#       pacman -S mingw-w64-i686-toolchain mingw-w64-i686-gcc make
#   Then:
#       make            build the kernel ELF and raw binary
#       make iso        build a bootable ISO with GRUB
#       make run        boot it under QEMU with a serial log
#       make debug      boot it under QEMU with GDB on :1234
#
# HOW TO BUILD ON LINUX
#   apt install gcc-multilib grub-pc-bin grub-common xorriso qemu-system-x86
#   make && make iso && make run
#
# HOW TO BUILD ON macOS
#   brew install gnu-sed xorriso qemu
#   The compiler is already multilib on Apple Silicon. On Intel macOS
#   install i686-elf-gcc and override CC in the environment.
# ===========================================================================

# ----------------------------------------------------------------------------
# Toolchain
# ----------------------------------------------------------------------------

CC      := gcc
LD      := ld
OBJCOPY := objcopy
OBJDUMP := objdump
SIZE    := size
NM      := nm

# GRUB tooling. Only needed for `make iso`. Its absence does not stop the
# kernel from building, so it is discovered rather than required.
GRUB_MKRESCUE ?= grub-mkrescue
XORRISO        ?= xorriso

# QEMU. `make run` uses the 32-bit machine type because the kernel is 32-bit
# and we do not want the guest to be in a mode the kernel has no entry path
# for. That would fail confusingly rather than clearly.
QEMU ?= qemu-system-i386
QEMU_FLAGS := -cdrom voltraplay.iso -m 512 -serial stdio -display sdl

# ----------------------------------------------------------------------------
# Architecture flags
# ----------------------------------------------------------------------------
#
# -m32                target i386
# -march=i386         do not let the compiler emit anything newer than the
#                     oldest thing we claim to support; -march=pentium would
#                     quietly make the kernel unbootable on a 486-era machine
# -mtune=generic      no micro-architecture specific scheduling
# -mno-red-zone       the kernel is entered from interrupts; the red zone is
#                     not preserved across an interrupt, so using it means
#                     losing data every time a timer fires
# -mno-mmx -mno-sse   the boot code enables SSE itself; letting the compiler
# -mno-sse2           emit it in .text before that happens would fault
# -msoft-float        no SSE in generated code; boot.S calls fninit
# -mno-red-zone       see above
# -mno-80387         the FPU is enabled explicitly in boot.S
# -fno-pic            no position independent code; the kernel is linked at a
#                     fixed address so every pointer is a compile-time constant
# -fno-pie            same reason, at the linker level
# -fno-asynchronous-unwind-tables  nothing in the kernel unwinds
# -fno-stack-protector              canary would need runtime support
# -fno-builtin        never assume memcpy or memset exist; we define them
# ----------------------------------------------------------------------------

ARCH_FLAGS := -m32 -march=i386 -mtune=generic \
              -mno-red-zone -msoft-float -mno-mmx -mno-sse -mno-sse2 -mno-80387 \
              -fno-pic -fno-pie -fno-asynchronous-unwind-tables \
              -fno-stack-protector -fno-builtin

# ----------------------------------------------------------------------------
# Warning flags
# ----------------------------------------------------------------------------
#
# The kernel is new code with no downstream user to break, so it is held to a
# strict standard. -Werror is deliberate: a kernel that builds with warnings is
# a kernel where a pointer-width bug is being ignored, and on a freestanding
# 32-bit target those warnings are exactly the ones that matter.
# ----------------------------------------------------------------------------

WARN_FLAGS := -Wall -Wextra -Werror \
              -Wno-unused-parameter \
              -Wno-unused-function \
              -Wno-multichar \
              -Wstrict-prototypes \
              -Wmissing-prototypes \
              -Wshadow \
              -Wpointer-arith \
              -Wwrite-strings \
              -Wredundant-decls \
              -Wnested-externs \
              -Wold-style-definition

# ----------------------------------------------------------------------------
# Optimisation and debug
# ----------------------------------------------------------------------------
#
# -Os not -O2: the kernel fits in a 1MB window and every byte matters more than
# raw speed. -Os produces meaningfully smaller code for the same correctness.
#
# -g is always on. A kernel with no symbols is a kernel that cannot be debugged,
# and the cost is only in the debug sections that are never loaded.
# ----------------------------------------------------------------------------

OPT_FLAGS := -Os -g -fno-omit-frame-pointer

INCLUDES := -Iinclude

CFLAGS   := $(ARCH_FLAGS) $(WARN_FLAGS) $(OPT_FLAGS) $(INCLUDES) -ffreestanding -fno-builtin
ASFLAGS  := $(ARCH_FLAGS) -g -ffreestanding -Iinclude

# ----------------------------------------------------------------------------
# Link flags
# ----------------------------------------------------------------------------
#
# -nostdlib            no startup files, no libc
# -static              the kernel must be a single self-contained file
# --no-pie             fixed load address
# -z max-page-size=4096  the multiboot image must not be padded to 64KB, which
#                        would push the kernel out of its 1MB window
# ----------------------------------------------------------------------------

LDFLAGS := -m elf_i386 -nostdlib -static --no-pie -z max-page-size=4096 -T linker.ld

# ----------------------------------------------------------------------------
# Source layout
# ----------------------------------------------------------------------------
#
# Every .c and .S under boot/ and src/ is compiled. Nothing is listed by hand,
# because a hand-maintained object list is how a file silently stops being
# compiled after a rename and its symbols go missing at link time.
# ----------------------------------------------------------------------------

C_SOURCES := $(wildcard src/*.c)
S_SOURCES := $(wildcard src/*.S) $(wildcard boot/*.S)

# Objects go into build/obj/ mirroring the source path, NOT beside their source.
#
# This is not tidiness, it is a correctness requirement. src/isr.c and src/isr.S
# share a base name, so a flat "%.c -> %.o" rule produces two files both called
# src/isr.o. The second to be written wins, and which one that is depends on the
# order make happened to walk the directory. The symptom is an unresolvable
# `isr_stub_handler`: the C half of the file is the one that defines it, and it
# was silently overwritten by the assembly.
#
# Preserving the directory also keeps src/ free of build artefacts, which matters
# because `git status` is how the rest of this repository is checked for stray
# files.
C_OBJECTS := $(patsubst %.c,build/obj/%.o,$(C_SOURCES))
S_OBJECTS := $(patsubst %.S,build/obj/%.asm.o,$(S_SOURCES))

# Every object directory has to exist before any recipe runs, so the pattern
# rules do not each carry their own mkdir.
$(shell mkdir -p build/obj/src build/obj/boot build/obj/modules 2>/dev/null)

OBJECTS := $(C_OBJECTS) $(S_OBJECTS)

# Modules are the optional drivers. They are linked into the same image rather
# than loaded as separate multiboot modules, because a driver that is not
# linked in cannot be debugged with symbols and there is no benefit to the
# split at this size.
MODULE_SOURCES := $(wildcard modules/*.c)
MODULE_OBJECTS := $(patsubst %.c,build/obj/%.o,$(MODULE_SOURCES))

ALL_OBJECTS := $(OBJECTS) $(MODULE_OBJECTS)

# ----------------------------------------------------------------------------
# Targets
# ----------------------------------------------------------------------------

TARGET := voltraplay-kernel.elf
BINARY := voltraplay-kernel.bin
ISO    := voltraplay.iso

.PHONY: all clean iso run debug gdb check-map symbols sizes help

all: $(TARGET) $(BINARY) sizes

help:
	@echo "VoltraPlay kernel build targets:"
	@echo "  make            build the kernel ELF and raw binary"
	@echo "  make iso        build a bootable ISO image (needs grub-mkrescue)"
	@echo "  make run        boot the ISO under QEMU"
	@echo "  make debug      boot under QEMU paused with GDB on :1234"
	@echo "  make check-map  dump the memory map the linker produced"
	@echo "  make symbols    list every symbol, for debugging a crash"
	@echo "  make sizes      show section sizes against the 1MB window"
	@echo "  make clean      remove all build output"

# ----------------------------------------------------------------------------
# Compilation
# ----------------------------------------------------------------------------

# One .c -> one .o rule. The dependency on the headers is generated by -MMD
# below, so adding an include does not require editing this file.
# The pattern rules create the output directory themselves. A static order-only
# prerequisite would need every directory listed by hand and would silently stop
# working the first time a new source directory appeared.
build/obj/%.o: %.c
	@mkdir -p $(dir $@)
	$(CC) $(CFLAGS) -MMD -MP -MP -MF $(@:.o=.d) -c $< -o $@

# Assembly is preprocessed (.S) and compiled, not assembled directly, so it can
# include kernel headers for constants rather than hard-coding magic numbers.
#
# The object name ends in .asm.o rather than .o. That is what keeps
# src/isr.S and src/isr.c from colliding on src/isr.o; see the note on
# C_OBJECTS above.
build/obj/%.asm.o: %.S
	@mkdir -p $(dir $@)
	$(CC) $(ASFLAGS) -MMD -MP -MF $(@:.o=.d) -c $< -o $@

# ----------------------------------------------------------------------------
# Linking
# ----------------------------------------------------------------------------

$(TARGET): $(ALL_OBJECTS) linker.ld
	@echo "  LD    $@"
	@$(LD) $(LDFLAGS) -o $@ $(ALL_OBJECTS)

$(BINARY): $(TARGET)
	@echo "  OBJCOPY $@"
	@$(OBJCOPY) -O binary --gap-fill=0x00 $(TARGET) $@

# ----------------------------------------------------------------------------
# Bootable image
#
# The staged directory mirrors a real microSD card layout. Partition 1 is a FAT
# partition holding the bootloader and the kernel; the store partition comes
# later and is not part of the ISO because it is provisioned separately.
# ----------------------------------------------------------------------------

iso: $(ISO)

$(ISO): $(TARGET) grub.cfg
	@echo "  ISO   $@"
	@if command -v $(GRUB_MKRESCUE) >/dev/null 2>&1; then \
		mkdir -p build/isofiles/boot/grub; \
		cp $(TARGET) build/isofiles/boot/voltraplay-kernel.elf; \
		cp grub.cfg            build/isofiles/boot/grub/grub.cfg; \
		$(GRUB_MKRESCUE) -o $@ build/isofiles 2>&1 | tail -5; \
	else \
		echo "  !! grub-mkrescue not found. Install it with:"; \
		echo "     MSYS2:  pacman -S grub"; \
		echo "     Debian: apt install grub-pc-bin grub-common xorriso"; \
		exit 1; \
	fi

# ----------------------------------------------------------------------------
# Running and debugging
# ----------------------------------------------------------------------------

run: $(ISO)
	$(QEMU) $(QEMU_FLAGS)

# -S stops the CPU at reset so GDB can set breakpoints before a single kernel
# instruction executes. Without this the kernel has usually already faulted by
# the time GDB attaches.
debug: $(ISO)
	$(QEMU) $(QEMU_FLAGS) -s -S

gdb:
	gdb -ex "target remote :1234" \
	    -ex "symbol-file $(TARGET)" \
	    -ex "break *kmain" \
	    -ex "continue" \
	    -ex "info registers" \
	    voltraplay-kernel.elf

# ----------------------------------------------------------------------------
# Diagnostics
# ----------------------------------------------------------------------------

# Confirms the kernel really landed in its 1MB window. A wrong result here
# means the linker script was not used, and the kernel will fault at an
# address nobody can explain.
check-map: $(TARGET)
	@echo "Section map (expect .text near 0x00100000):"
	@$(SIZE) -A $(TARGET)

symbols: $(TARGET)
	@$(NM) -n -C $(TARGET)

sizes: $(TARGET)
	@echo "Kernel section sizes:"
	@$(SIZE) -A $(TARGET) | head -20
	@echo ""
	@echo "Window budget: 0x00100000 - 0x00200000 (1 MiB)"

# ----------------------------------------------------------------------------
# Housekeeping
# ----------------------------------------------------------------------------

clean:
	rm -rf build $(OBJECTS) $(MODULE_OBJECTS) $(TARGET) $(BINARY) $(ISO)
	rm -f $(C_OBJECTS:.o=.d) $(S_OBJECTS:.o=.d)

# Include the generated dependency files. -MP makes each one phony its header,
# so deleting a header does not break the build.
-include $(ALL_OBJECTS:.o=.d)