#!/usr/bin/env node
/**
 * ============================================================================
 * VOLTRAPLAY ISO IMAGE BUILDER
 * ============================================================================
 *
 * Writes a BIOS-bootable CD-ROM image containing the VoltraPlay kernel, using
 * only Node's own Buffer API. The build machine has no xorriso, no mkisofs and
 * no genisoimage, so the ISO9660 structures are produced here rather than
 * shelled out to a tool that is not installed.
 *
 * WHAT THE IMAGE HAS TO SATISFY
 *
 * A BIOS boots an El Torito no-emulation CD by:
 *
 *   1. reading the Primary Volume Descriptor at logical block 16 to confirm the
 *      disc is ISO9660 ("CD001" at offset 1);
 *   2. looking for a Boot Record Volume Descriptor (type 0) whose boot system
 *      identifier reads "EL TORITO SPECIFICATION" and which points at a boot
 *      catalog;
 *   3. reading the catalog's default entry, which names the load segment, the
 *      number of 512-byte sectors to load, and the logical block the boot image
 *      starts at;
 *   4. loading that image at 0x7C00 and jumping to it with the drive number in
 *      DL.
 *
 * The boot image this builder is given is VoltraPlay's own loader, which does
 * the rest. The kernel is stored as an ordinary file too, so the disc mounts,
 * and it is placed at a fixed logical block so the loader can be assembled with
 * the right byte offset without the two having to negotiate at boot time.
 *
 * LAYOUT
 *
 *   LBA 0..15    system area (zeros)
 *   LBA 16       primary volume descriptor
 *   LBA 17       boot record volume descriptor
 *   LBA 18       volume descriptor set terminator
 *   LBA 19       boot catalog
 *   LBA 20..27   boot image (max 8 sectors = 4096 bytes)
 *   LBA 28       root directory
 *   LBA 29       type-L path table
 *   LBA 30       type-M path table
 *   LBA 31       (reserved)
 *   LBA 32..     kernel file, KERNEL.BIN;1
 *
 * The kernel's byte offset on the disc is therefore 32 * 2048 = 0x10000, which
 * is the default the boot loader is assembled with.
 * ============================================================================
 */

'use strict';

const fs = require('fs');
const path = require('path');

// ----------------------------------------------------------------------------
// SECTOR AND LAYOUT CONSTANTS
// ----------------------------------------------------------------------------

const SECTOR_SIZE = 2048;

const LBA_PVD = 16;
const LBA_BOOT_RECORD = 17;
const LBA_TERMINATOR = 18;
const LBA_BOOT_CATALOG = 19;
const LBA_BOOT_IMAGE = 20;
const LBA_ROOT_DIR = 28;
const LBA_PATH_TABLE_L = 29;
const LBA_PATH_TABLE_M = 30;
const LBA_KERNEL = 32;

// The most the boot image may occupy before it would run into the root
// directory record's sector.
const BOOT_IMAGE_MAX_SECTORS = LBA_ROOT_DIR - LBA_BOOT_IMAGE;

const KERNEL_FILE_IDENTIFIER = 'KERNEL.BIN;1';

// ----------------------------------------------------------------------------
// SMALL WRITERS
//
// ISO9660 stores most numeric fields twice: once little-endian and once
// big-endian, so that a reader of either byte order can use the disc. Writing
// both from one place is the only way to keep them from drifting apart.
// ----------------------------------------------------------------------------

function writeU16LE(buffer, offset, value) {
    buffer.writeUInt16LE(value & 0xffff, offset);
}

function writeU16BE(buffer, offset, value) {
    buffer.writeUInt16BE(value & 0xffff, offset);
}

function writeBothEndian16(buffer, offset, value) {
    writeU16LE(buffer, offset, value);
    writeU16BE(buffer, offset + 2, value);
}

function writeU32LE(buffer, offset, value) {
    buffer.writeUInt32LE(value >>> 0, offset);
}

function writeU32BE(buffer, offset, value) {
    buffer.writeUInt32BE(value >>> 0, offset);
}

function writeBothEndian32(buffer, offset, value) {
    writeU32LE(buffer, offset, value);
    writeU32BE(buffer, offset + 4, value);
}

function writeAscii(buffer, offset, text, length) {
    const bytes = Buffer.from(text, 'ascii');
    buffer.fill(0x20, offset, offset + length);       // ISO pads text with spaces
    bytes.copy(buffer, offset, 0, Math.min(bytes.length, length));
}

function writeZeros(buffer, offset, length) {
    buffer.fill(0x00, offset, offset + length);
}

// ----------------------------------------------------------------------------
// TIMESTAMPS
//
// ISO9660 has two timestamp encodings and neither is Unix time. The 7-byte
// form is used inside directory records; the 17-byte form is used in the volume
// descriptor. Both are written as fixed values because a reproducible image is
// worth more than a truthful mtime: two builds of the same source should
// produce byte-identical discs.
// ----------------------------------------------------------------------------

const BUILD_TIMESTAMP = {
    year: 2026,
    month: 10,
    day: 13,
    hour: 0,
    minute: 0,
    second: 0,
};

function writeDirectoryTimestamp(buffer, offset) {
    buffer[offset + 0] = BUILD_TIMESTAMP.year - 1900;
    buffer[offset + 1] = BUILD_TIMESTAMP.month;
    buffer[offset + 2] = BUILD_TIMESTAMP.day;
    buffer[offset + 3] = BUILD_TIMESTAMP.hour;
    buffer[offset + 4] = BUILD_TIMESTAMP.minute;
    buffer[offset + 5] = BUILD_TIMESTAMP.second;
    buffer[offset + 6] = 0;                            // GMT offset in 15-minute steps
}

function writeVolumeTimestamp(buffer, offset) {
    const stamp =
        String(BUILD_TIMESTAMP.year).padStart(4, '0') +
        String(BUILD_TIMESTAMP.month).padStart(2, '0') +
        String(BUILD_TIMESTAMP.day).padStart(2, '0') +
        String(BUILD_TIMESTAMP.hour).padStart(2, '0') +
        String(BUILD_TIMESTAMP.minute).padStart(2, '0') +
        String(BUILD_TIMESTAMP.second).padStart(2, '0') +
        '00';
    writeAscii(buffer, offset, stamp, 16);
    buffer[offset + 16] = 0;
}

// ----------------------------------------------------------------------------
// DIRECTORY RECORDS
//
// A directory record is 33 bytes of fixed fields followed by the file
// identifier and, if the total is odd, one padding byte. The identifier for a
// file carries a ";1" version suffix; the identifiers for the "." and ".."
// entries are single bytes 0x00 and 0x01.
// ----------------------------------------------------------------------------

function writeDirectoryRecord(buffer, offset, options) {
    const {
        extentLba,
        dataLength,
        flags,
        identifierBytes,
    } = options;

    let recordLength = 33 + identifierBytes.length;
    if (recordLength % 2 !== 0) {
        recordLength += 1;
    }

    buffer[offset + 0] = recordLength;
    buffer[offset + 1] = 0;                            // extended attribute length
    writeBothEndian32(buffer, offset + 2, extentLba);
    writeBothEndian32(buffer, offset + 10, dataLength);
    writeDirectoryTimestamp(buffer, offset + 18);
    buffer[offset + 25] = flags;
    buffer[offset + 26] = 0;                           // file unit size
    buffer[offset + 27] = 0;                           // interleave gap
    writeBothEndian16(buffer, offset + 28, 1);         // volume sequence number
    buffer[offset + 32] = identifierBytes.length;
    identifierBytes.copy(buffer, offset + 33);

    // The padding byte, when present, is already zero because the whole image
    // is allocated zero-filled.
    return recordLength;
}

// ----------------------------------------------------------------------------
// VOLUME DESCRIPTORS
// ----------------------------------------------------------------------------

function buildPrimaryVolumeDescriptor(totalSectors, rootDirectoryExtentLength) {
    const sector = Buffer.alloc(SECTOR_SIZE);

    sector[0] = 0x01;                                  // primary volume descriptor
    writeAscii(sector, 1, 'CD001', 5);
    sector[6] = 0x01;                                  // version

    writeAscii(sector, 8, 'VOLTRAPLAY', 32);           // system identifier
    writeAscii(sector, 40, 'VOLTRAPLAY', 32);          // volume identifier

    writeZeros(sector, 72, 8);
    writeBothEndian32(sector, 80, totalSectors);
    writeZeros(sector, 88, 32);

    writeBothEndian16(sector, 120, 1);                 // volume set size
    writeBothEndian16(sector, 124, 1);                 // volume sequence number
    writeBothEndian16(sector, 128, SECTOR_SIZE);       // logical block size

    const pathTableSize = 10;                          // one root entry: 8 + 1 + 1
    writeBothEndian32(sector, 132, pathTableSize);
    writeU32LE(sector, 140, LBA_PATH_TABLE_L);
    writeU32LE(sector, 144, 0);                        // optional L path table
    writeU32BE(sector, 148, LBA_PATH_TABLE_M);
    writeU32BE(sector, 152, 0);                        // optional M path table

    writeDirectoryRecord(sector, 156, {
        extentLba: LBA_ROOT_DIR,
        dataLength: rootDirectoryExtentLength,
        flags: 0x02,                                   // directory
        identifierBytes: Buffer.from([0x00]),
    });

    writeAscii(sector, 190, '', 128);                  // volume set identifier
    writeAscii(sector, 318, 'VOLTRAPLAY', 128);        // publisher identifier
    writeAscii(sector, 446, 'VOLTRAPLAY', 128);        // data preparer identifier
    writeAscii(sector, 574, 'VOLTRAPLAY KERNEL 0.1.0', 128); // application identifier

    writeAscii(sector, 702, '', 37);                   // copyright file identifier
    writeAscii(sector, 739, '', 37);                   // abstract file identifier
    writeAscii(sector, 776, '', 37);                   // bibliographic file identifier

    writeVolumeTimestamp(sector, 813);                 // creation
    writeVolumeTimestamp(sector, 830);                 // modification
    writeAscii(sector, 847, '0000000000000000', 16);   // expiration: never
    sector[847 + 16] = 0;
    writeVolumeTimestamp(sector, 864);                 // effective

    sector[881] = 0x01;                                // file structure version
    sector[882] = 0x00;

    return sector;
}

function buildBootRecordVolumeDescriptor() {
    const sector = Buffer.alloc(SECTOR_SIZE);

    sector[0] = 0x00;                                  // boot record descriptor
    writeAscii(sector, 1, 'CD001', 5);
    sector[6] = 0x01;

    // The boot system identifier is the string a BIOS matches on. It is exactly
    // "EL TORITO SPECIFICATION" padded with zero bytes, not spaces.
    sector.fill(0x00, 7, 39);
    writeAscii(sector, 7, 'EL TORITO SPECIFICATION', 32);

    writeZeros(sector, 39, 32);
    writeU32LE(sector, 71, LBA_BOOT_CATALOG);

    return sector;
}

function buildVolumeDescriptorSetTerminator() {
    const sector = Buffer.alloc(SECTOR_SIZE);
    sector[0] = 0xff;
    writeAscii(sector, 1, 'CD001', 5);
    sector[6] = 0x01;
    return sector;
}

// ----------------------------------------------------------------------------
// BOOT CATALOG
//
// Two 32-byte entries. The first is a validation entry whose 16-bit word sum
// must be zero modulo 65536; a BIOS that checks it and finds it wrong refuses
// to boot, so the checksum is computed rather than stubbed.
// ----------------------------------------------------------------------------

function computeValidationChecksum(catalog, offset) {
    let sum = 0;
    for (let i = 0; i < 16; i++) {
        const word = catalog.readUInt16LE(offset + i * 2);
        sum = (sum + word) & 0xffff;
    }
    return sum;
}

function buildBootCatalog(bootImageSectors) {
    const catalog = Buffer.alloc(SECTOR_SIZE);

    // Validation entry.
    catalog[0] = 0x01;                                 // header id
    catalog[1] = 0x00;                                 // platform: 80x86
    writeU16LE(catalog, 2, 0);                         // reserved
    writeAscii(catalog, 4, 'VOLTRAPLAY BOOT', 24);     // identifier
    writeU16LE(catalog, 28, 0);                        // checksum placeholder
    catalog[30] = 0x55;
    catalog[31] = 0xaa;

    // Fix the checksum now that every other byte of the entry is final.
    const checksum = (0x10000 - computeValidationChecksum(catalog, 0)) & 0xffff;
    writeU16LE(catalog, 28, checksum);

    // Default (and only) boot entry.
    const entry = 32;
    catalog[entry + 0] = 0x88;                         // bootable
    catalog[entry + 1] = 0x00;                         // no emulation
    writeU16LE(catalog, entry + 2, 0x0000);            // segment: 0 means 0x7C0
    catalog[entry + 4] = 0x00;                         // system type
    catalog[entry + 5] = 0x00;                         // unused
    writeU16LE(catalog, entry + 6, bootImageSectors);  // sectors to load
    writeU32LE(catalog, entry + 8, LBA_BOOT_IMAGE);    // where the image starts

    return catalog;
}

// ----------------------------------------------------------------------------
// ROOT DIRECTORY
// ----------------------------------------------------------------------------

function buildRootDirectory(kernelSize) {
    const sector = Buffer.alloc(SECTOR_SIZE);
    let offset = 0;

    offset += writeDirectoryRecord(sector, offset, {
        extentLba: LBA_ROOT_DIR,
        dataLength: SECTOR_SIZE,
        flags: 0x02,
        identifierBytes: Buffer.from([0x00]),
    });

    offset += writeDirectoryRecord(sector, offset, {
        extentLba: LBA_ROOT_DIR,
        dataLength: SECTOR_SIZE,
        flags: 0x02,
        identifierBytes: Buffer.from([0x01]),
    });

    offset += writeDirectoryRecord(sector, offset, {
        extentLba: LBA_KERNEL,
        dataLength: kernelSize,
        flags: 0x00,
        identifierBytes: Buffer.from(KERNEL_FILE_IDENTIFIER, 'ascii'),
    });

    if (offset > SECTOR_SIZE) {
        throw new Error('root directory overflowed one sector');
    }

    return sector;
}

// ----------------------------------------------------------------------------
// PATH TABLES
//
// One entry, for the root directory. The big-endian variant differs only in the
// byte order of its extent and parent fields.
// ----------------------------------------------------------------------------

function buildPathTable(bigEndian) {
    const table = Buffer.alloc(16);

    table[0] = 1;                                      // identifier length
    table[1] = 0;                                      // extended attribute length
    if (bigEndian) {
        writeU32BE(table, 2, LBA_ROOT_DIR);
        writeU16BE(table, 6, 1);
    } else {
        writeU32LE(table, 2, LBA_ROOT_DIR);
        writeU16LE(table, 6, 1);
    }
    table[8] = 0x00;                                   // root identifier
    table[9] = 0x00;                                   // pad to even length

    return table;
}

// ----------------------------------------------------------------------------
// ASSEMBLY
// ----------------------------------------------------------------------------

function buildIso(bootImage, kernelImage, outputPath) {
    const bootImageSectors = Math.ceil(bootImage.length / 512);
    if (bootImageSectors > BOOT_IMAGE_MAX_SECTORS) {
        throw new Error(
            `boot image is ${bootImageSectors} sectors; the layout reserves ` +
            `${BOOT_IMAGE_MAX_SECTORS}. Enlarge the gap before the root ` +
            `directory or shrink the loader.`);
    }

    const kernelSectors = Math.ceil(kernelImage.length / SECTOR_SIZE);
    const totalSectors = LBA_KERNEL + kernelSectors;
    const image = Buffer.alloc(totalSectors * SECTOR_SIZE);

    buildPrimaryVolumeDescriptor(totalSectors, SECTOR_SIZE)
        .copy(image, LBA_PVD * SECTOR_SIZE);
    buildBootRecordVolumeDescriptor()
        .copy(image, LBA_BOOT_RECORD * SECTOR_SIZE);
    buildVolumeDescriptorSetTerminator()
        .copy(image, LBA_TERMINATOR * SECTOR_SIZE);
    buildBootCatalog(bootImageSectors)
        .copy(image, LBA_BOOT_CATALOG * SECTOR_SIZE);
    bootImage.copy(image, LBA_BOOT_IMAGE * SECTOR_SIZE);
    buildRootDirectory(kernelImage.length)
        .copy(image, LBA_ROOT_DIR * SECTOR_SIZE);
    buildPathTable(false)
        .copy(image, LBA_PATH_TABLE_L * SECTOR_SIZE);
    buildPathTable(true)
        .copy(image, LBA_PATH_TABLE_M * SECTOR_SIZE);
    kernelImage.copy(image, LBA_KERNEL * SECTOR_SIZE);

    fs.writeFileSync(outputPath, image);

    return {
        bootImageSectors,
        kernelSectors,
        totalSectors,
        kernelByteOffset: LBA_KERNEL * SECTOR_SIZE,
        bytes: image.length,
    };
}

// ----------------------------------------------------------------------------
// ENTRY POINT
// ----------------------------------------------------------------------------

function main() {
    const [bootImagePath, kernelPath, outputPath] = process.argv.slice(2);

    if (!bootImagePath || !kernelPath || !outputPath) {
        console.error(
            'usage: node mkiso.js <boot-image.bin> <kernel.bin> <output.iso>');
        process.exit(2);
    }

    const bootImage = fs.readFileSync(bootImagePath);
    const kernelImage = fs.readFileSync(kernelPath);

    if (bootImage.length === 0) {
        throw new Error(`boot image ${bootImagePath} is empty`);
    }
    if (kernelImage.length === 0) {
        throw new Error(`kernel image ${kernelPath} is empty`);
    }

    const result = buildIso(bootImage, kernelImage, outputPath);

    console.log(`  iso         : ${path.basename(outputPath)}`);
    console.log(`  boot image  : ${result.bootImageSectors} x 512 B sectors`);
    console.log(`  kernel file : ${result.kernelSectors} x 2048 B sectors`);
    console.log(`  kernel at   : byte 0x${result.kernelByteOffset.toString(16)}`);
    console.log(`  total size  : ${result.bytes} bytes (${result.totalSectors} sectors)`);
}

main();
