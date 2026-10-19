#include "elf.h"
#include "vmm.h"
#include "pmm.h"
#include "heap.h"
#include "string.h"
#include "vga.h"

// ----------------------------------------------------------------------------
// INTERNAL HELPERS
// ----------------------------------------------------------------------------

static bool is_valid_elf(const uint8_t *ident) {
    return (ident[0] == ELFMAG0 &&
            ident[1] == ELFMAG1 &&
            ident[2] == ELFMAG2 &&
            ident[3] == ELFMAG3);
}

// ----------------------------------------------------------------------------
// 64-BIT ELF LOADER (LINUX ABI COMPATIBLE)
// ----------------------------------------------------------------------------

task_struct_t* elf64_load_executable(const char* path, char* const argv[], char* const envp[]) {
    (void)argv;
    (void)envp;

    // 1. Open the executable via the VFS
    file_t* file = vfs_open(path, 0);
    if (!file) {
        printk("[ELF64] Failed to open executable: %s\n", path);
        return NULL;
    }

    // 2. Read the 64-bit ELF Header
    elf64_ehdr_t ehdr;
    if (vfs_read(file, &ehdr, sizeof(elf64_ehdr_t)) != sizeof(elf64_ehdr_t)) {
        printk("[ELF64] Failed to read ELF64 header: %s\n", path);
        vfs_close(file);
        return NULL;
    }

    if (!is_valid_elf(ehdr.e_ident)) {
        printk("[ELF64] Invalid ELF magic: %s\n", path);
        vfs_close(file);
        return NULL;
    }

    if (ehdr.e_ident[4] != ELFCLASS64) {
        printk("[ELF64] Binary is not 64-bit (class=%d): %s\n", ehdr.e_ident[4], path);
        vfs_close(file);
        return NULL;
    }

    if (ehdr.e_machine != EM_X86_64) {
        printk("[ELF64] Binary machine is not x86_64 (machine=%d): %s\n", ehdr.e_machine, path);
        vfs_close(file);
        return NULL;
    }

    // 3. Create isolated 64-bit Virtual Memory Space (PML4)
    pml4_t* process_pml4 = vmm_create_address_space();
    if (!process_pml4) {
        vfs_close(file);
        return NULL;
    }

    // 4. Parse Program Headers (PT_LOAD segments)
    file->offset = ehdr.e_phoff;
    for (int i = 0; i < ehdr.e_phnum; i++) {
        elf64_phdr_t phdr;
        if (vfs_read(file, &phdr, sizeof(elf64_phdr_t)) != sizeof(elf64_phdr_t)) break;

        if (phdr.p_type == PT_LOAD) {
            uint64_t virt_base = phdr.p_vaddr & ~(PAGE_SIZE - 1);
            uint64_t virt_end = (phdr.p_vaddr + phdr.p_memsz + PAGE_SIZE - 1) & ~(PAGE_SIZE - 1);
            uint64_t num_pages = (virt_end - virt_base) / PAGE_SIZE;
            uint64_t offset_in_first_page = phdr.p_vaddr & (PAGE_SIZE - 1);

            uint64_t vmm_flags = PAGE_PRESENT | PAGE_USER;
            if (phdr.p_flags & PF_W) vmm_flags |= PAGE_WRITE;
            if (!(phdr.p_flags & PF_X)) vmm_flags |= PAGE_NX;

            uint64_t bytes_copied = 0;
            for (uint64_t p = 0; p < num_pages; p++) {
                page_t* phys_page = alloc_page(ZONE_NORMAL);
                if (!phys_page) break;

                uint64_t phys_addr = page_to_phys(phys_page);
                memset((void*)(uintptr_t)phys_addr, 0, PAGE_SIZE);

                // Map physical page into process PML4
                vmm_map_page(process_pml4, virt_base + (p * PAGE_SIZE), phys_addr, vmm_flags);

                // Copy segment file bytes into this physical page
                if (bytes_copied < phdr.p_filesz) {
                    uint64_t page_offset = (p == 0) ? offset_in_first_page : 0;
                    uint64_t space_in_page = PAGE_SIZE - page_offset;
                    uint64_t bytes_to_read = phdr.p_filesz - bytes_copied;
                    if (bytes_to_read > space_in_page) bytes_to_read = space_in_page;

                    uint64_t old_offset = file->offset;
                    file->offset = phdr.p_offset + bytes_copied;
                    vfs_read(file, (void*)(uintptr_t)(phys_addr + page_offset), bytes_to_read);
                    file->offset = old_offset;

                    bytes_copied += bytes_to_read;
                }
            }
        }
    }

    // 5. Allocate 64-bit User Space Stack (32KB near 0x00007FFFFFFFFFF0)
    uint64_t user_stack_base = 0x00007FFFFFFF8000ULL;
    uint64_t user_stack_top  = 0x00007FFFFFFFFFF0ULL;
    for (uint64_t addr = user_stack_base; addr <= user_stack_top; addr += PAGE_SIZE) {
        page_t* stack_page = alloc_page(ZONE_NORMAL);
        if (stack_page) {
            uint64_t phys_stack = page_to_phys(stack_page);
            memset((void*)(uintptr_t)phys_stack, 0, PAGE_SIZE);
            vmm_map_page(process_pml4, addr, phys_stack, PAGE_PRESENT | PAGE_WRITE | PAGE_USER);
        }
    }

    // 6. Setup Task Control Block
    task_struct_t* task = create_task(NULL);
    if (task) {
        task->cr3 = process_pml4;
        printk("[ELF64] Loaded %s | Entry: 0x%016llx | Stack: 0x%016llx\n", 
               path, (unsigned long long)ehdr.e_entry, (unsigned long long)user_stack_top);
    }

    vfs_close(file);
    return task;
}

task_struct_t* elf_load_executable(const char* path) {
    return elf64_load_executable(path, NULL, NULL);
}

// ----------------------------------------------------------------------------
// RING 3 PRIVILEGE DROP (64-BIT LONG MODE)
// ----------------------------------------------------------------------------

void switch_to_user_mode_64(uint64_t entry_point, uint64_t user_stack) {
    asm volatile(
        "cli \n\t"
        "mov $0x1B, %%ax \n\t"  // User Data Segment (0x18 | 3 RPL)
        "mov %%ax, %%ds \n\t"
        "mov %%ax, %%es \n\t"
        "mov %%ax, %%fs \n\t"
        "mov %%ax, %%gs \n\t"

        "pushq $0x1B \n\t"      // SS
        "pushq %0 \n\t"         // RSP
        "pushfq \n\t"           // RFLAGS
        "popq %%rax \n\t"
        "orq $0x200, %%rax \n\t" // Enable Interrupts (IF)
        "pushq %%rax \n\t"      // RFLAGS back onto stack
        "pushq $0x23 \n\t"      // CS (User Code 0x20 | 3 RPL)
        "pushq %1 \n\t"         // RIP (Entry Point)
        "iretq \n\t"            // Return into Ring 3 64-bit Long Mode!
        :
        : "r"(user_stack), "r"(entry_point)
        : "memory", "rax"
    );
}

void switch_to_user_mode(uint32_t entry_point, uint32_t user_stack) {
    switch_to_user_mode_64((uint64_t)entry_point, (uint64_t)user_stack);
}
