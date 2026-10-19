CC = gcc
AS = as --64
CFLAGS = -m64 -ffreestanding -fno-pie -fno-pic -std=gnu99 -O2 -Wall -Wextra -Iinclude \
         -fno-stack-protector
LDFLAGS = -nostdlib -n
TARGET_FORMAT = elf64-x86-64
TARGET_EMULATION = elf_x86_64

OBJS = boot.o \
       kernel.o \
       src/vga.o \
       src/ports.o \
       src/string.o \
       src/gdt.o \
       src/gdt_flush.o \
       src/idt.o \
       src/idt_load.o \
       src/isr.o \
       src/interrupt.o \
       src/keyboard.o \
       src/pmm.o \
       src/vmm.o \
       src/heap.o \
       src/pci.o \
       src/timer.o \
       src/ata.o \
       src/vfs.o \
       src/fat32.o \
       src/graphics.o \
       src/font.o \
       src/mouse.o \
       src/window.o \
       src/task.o \
       src/task_switch.o \
       src/syscall.o \
       src/syscall64_entry.o \
       src/linux_syscall.o \
       src/user.o \
       src/tss_flush.o \
       src/elf.o \
       src/rtl8139.o \
       src/vds_compositor.o \
       src/ahci.o \
       src/nvme.o \
       src/pe_loader.o \
       src/smp_trampoline.o \
       src/apic.o \
       src/smp.o \
       src/drm.o \
       src/net.o \
       src/sound.o \
       src/file_manager.o \
       src/net_stack.o \
       src/device_manager.o \
       src/vfs_subsystem.o \
       src/keyboard_layout.o \
       src/input_processor.o \
       src/accelerometer.o \
       src/hinge_sensor.o \
       src/touch_controller.o \
       src/stylus_driver.o \
       src/palm_rejector.o

all: voltraos.iso

# Compile .c -> PE object -> convert to ELF64 object
%.o: %.c
	$(CC) $(CFLAGS) -c $< -o $@
	objcopy -O $(TARGET_FORMAT) $@ $@

# Assemble .s -> ELF64 object directly (as --64 produces ELF64 on this toolchain)
%.o: %.s
	$(AS) $< -o $@

# Special rule for boot.s (mixed 32/64-bit code)
boot.o: boot.s
	$(AS) boot.s -o boot.o

voltraos.bin: $(OBJS) linker.ld
	ld -T linker.ld -m $(TARGET_EMULATION) -o voltraos.bin $(OBJS) $(LDFLAGS)

voltraos.iso: voltraos.bin grub.cfg
	mkdir -p isodir/boot/grub
	cp voltraos.bin isodir/boot/voltraos.bin
	cp grub.cfg isodir/boot/grub/grub.cfg
	cp -r ../OOBE_Native isodir/ || true
	cp -r ../boot_sequence isodir/ || true
	cp -r ../lock_screen isodir/ || true
	grub-mkrescue -o voltraos.iso isodir

clean:
	rm -f $(OBJS) voltraos.bin voltraos.iso
	rm -rf isodir

modules: sound_init file_manager_init net_stack_init

sound_init: src/sound.o
	@echo "[MODULE] sound_init compiled successfully"

file_manager_init: src/file_manager.o
	@echo "[MODULE] file_manager_init compiled successfully"

net_stack_init: src/net_stack.o
	@echo "[MODULE] net_stack_init compiled successfully"

test: voltraos.iso
	@echo "[TEST] VoltraOS 64-Bit ISO ready for testing"
	@echo "[TEST] Kernel: x86_64 Long Mode | Linux Syscall ABI | 4-Level Paging"

debug: CFLAGS += -g -DDEBUG
debug: voltraos.bin
	@echo "[DEBUG] 64-Bit Kernel compiled with debug symbols"
