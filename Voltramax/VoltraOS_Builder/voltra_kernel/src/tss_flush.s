.code64
.global tss_flush

tss_flush:
    /* Load the 64-bit TSS Entry (Selector 0x28 in GDT) */
    mov $0x28, %ax
    ltr %ax
    ret
