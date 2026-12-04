.pragma library

// ---------------------------------------------------------------------------
// QrCode.js — a real QR Code encoder (Model 2, byte mode).
//
// Implements the actual standard: GF(256) Reed-Solomon error correction,
// data masking with penalty scoring, format/version information bits. The
// output is a boolean matrix a phone camera can genuinely scan — used by the
// ParentalControls page to show family.xakteir.com/connect/<token>/...
// Supports versions 1-10 at ECC level M (~84-214 bytes), far more than the
// connect link ever needs.
// ---------------------------------------------------------------------------

// ---- Galois field GF(256), primitive polynomial 0x11D ---------------------
var EXP = new Array(256)
var LOG = new Array(256)
;(function initGF() {
    var x = 1
    for (var i = 0; i < 255; i++) {
        EXP[i] = x
        LOG[x] = i
        x <<= 1
        if (x & 0x100)
            x ^= 0x11D
    }
    EXP[255] = EXP[0]
})()

function gfMul(a, b) {
    if (a === 0 || b === 0)
        return 0
    return EXP[(LOG[a] + LOG[b]) % 255]
}

// ---- Version tables (ECC level M only — all we need) ----------------------
// [totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
var VERSIONS = {
    1:  [26,   10, 1, 16, 0, 0],
    2:  [44,   16, 1, 28, 0, 0],
    3:  [70,   26, 1, 44, 0, 0],
    4:  [100,  18, 2, 32, 0, 0],
    5:  [134,  24, 2, 43, 0, 0],
    6:  [172,  16, 4, 27, 0, 0],
    7:  [196,  18, 4, 31, 0, 0],
    8:  [242,  22, 2, 38, 2, 39],
    9:  [292,  22, 3, 36, 2, 37],
    10: [346,  26, 4, 43, 1, 44]
}

var ALIGNMENT = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
}

function dataCapacity(v) {
    var t = VERSIONS[v]
    return t[2] * t[3] + t[4] * t[5]     // total data codewords
}

// ---- Reed-Solomon ----------------------------------------------------------
function rsGenerator(degree) {
    var poly = [1]
    for (var d = 0; d < degree; d++) {
        var next = new Array(poly.length + 1)
        for (var z = 0; z < next.length; z++)
            next[z] = 0
        for (var i = 0; i < poly.length; i++) {
            next[i] ^= poly[i]
            next[i + 1] ^= gfMul(poly[i], EXP[d])
        }
        poly = next
    }
    return poly
}

function rsRemainder(data, ecLen) {
    var gen = rsGenerator(ecLen)
    var res = new Array(ecLen)
    for (var i = 0; i < ecLen; i++)
        res[i] = 0
    for (var d = 0; d < data.length; d++) {
        var factor = data[d] ^ res[0]
        res.shift()
        res.push(0)
        for (var g = 0; g < gen.length - 1; g++)
            res[g] ^= gfMul(gen[g + 1], factor)
    }
    return res
}

// ---- Bit buffer ------------------------------------------------------------
function BitBuf() { this.bytes = []; this.len = 0 }
BitBuf.prototype.put = function(value, bits) {
    for (var i = bits - 1; i >= 0; i--)
        this.bytes.push((value >>> i) & 1)
    this.len += bits
}

// ---- Encode: text -> { size, modules } ------------------------------------
// mode 0100 (byte), ECC M, version chosen to fit.
function encode(text) {
    // UTF-8 bytes (the link is ASCII, but be correct anyway)
    var data = []
    for (var i = 0; i < text.length; i++) {
        var c = text.charCodeAt(i)
        if (c < 0x80)
            data.push(c)
        else if (c < 0x800) {
            data.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F))
        } else {
            data.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F))
        }
    }

    // pick the smallest version that fits
    var version = 0
    for (var v = 1; v <= 10; v++) {
        // 4 mode bits + 8 count bits (versions 1-9) or 16 (10+) + data
        var headerBytes = (4 + (v < 10 ? 8 : 16) + 7) >> 3
        if (data.length + headerBytes <= dataCapacity(v)) {
            version = v
            break
        }
    }
    if (version === 0)
        return null                              // too long for v10-M

    var t = VERSIONS[version]
    var ecPerBlock = t[1]
    var g1Blocks = t[2], g1Data = t[3], g2Blocks = t[4], g2Data = t[5]
    var totalData = g1Blocks * g1Data + g2Blocks * g2Data

    // ---- build the data bit stream ----
    var bb = new BitBuf()
    bb.put(0x4, 4)                                        // byte mode
    bb.put(data.length, version < 10 ? 8 : 16)            // char count
    for (var d = 0; d < data.length; d++)
        bb.put(data[d], 8)
    // terminator (up to 4 zero bits)
    var term = Math.min(4, totalData * 8 - bb.len)
    bb.put(0, term)
    // pad to byte boundary
    while (bb.len % 8 !== 0)
        bb.put(0, 1)
    // pad bytes 0xEC / 0x11
    var pads = [0xEC, 0x11]
    var p = 0
    while (bb.bytes.length < totalData) {
        bb.put(pads[p % 2], 8)
        p++
    }

    // ---- split into blocks, compute ECC, interleave ----
    var blocks = []
    var ecBlocks = []
    var pos = 0
    var b
    for (b = 0; b < g1Blocks; b++) {
        blocks.push(bb.bytes.slice(pos, pos + g1Data))
        pos += g1Data
    }
    for (b = 0; b < g2Blocks; b++) {
        blocks.push(bb.bytes.slice(pos, pos + g2Data))
        pos += g2Data
    }
    for (b = 0; b < blocks.length; b++)
        ecBlocks.push(rsRemainder(blocks[b], ecPerBlock))

    var out = []
    var maxData = Math.max(g1Data, g2Data)
    var i2
    for (i2 = 0; i2 < maxData; i2++)
        for (b = 0; b < blocks.length; b++)
            if (i2 < blocks[b].length)
                out.push(blocks[b][i2])
    for (i2 = 0; i2 < ecPerBlock; i2++)
        for (b = 0; b < ecBlocks.length; b++)
            out.push(ecBlocks[b][i2])

    // ---- matrix with function patterns ----
    var size = version * 4 + 17
    var m = [], reserved = []
    var r, c
    for (r = 0; r < size; r++) {
        m.push(new Array(size))
        reserved.push(new Array(size))
        for (c = 0; c < size; c++) {
            m[r][c] = false
            reserved[r][c] = false
        }
    }

    function setF(rr, cc, val) {
        if (rr < 0 || cc < 0 || rr >= size || cc >= size)
            return
        m[rr][cc] = val
        reserved[rr][cc] = true
    }

    // finders + separators
    var corners = [[0, 0], [0, size - 7], [size - 7, 0]]
    for (var f = 0; f < corners.length; f++) {
        var fr = corners[f][0], fc = corners[f][1]
        for (r = -1; r <= 7; r++)
            for (c = -1; c <= 7; c++) {
                var inRing = (r >= 0 && r <= 6 && c >= 0 && c <= 6)
                             && (r === 0 || r === 6 || c === 0 || c === 6
                                 || (r >= 2 && r <= 4 && c >= 2 && c <= 4))
                setF(fr + r, fc + c, inRing)
            }
    }

    // timing patterns
    for (i2 = 8; i2 < size - 8; i2++) {
        setF(6, i2, i2 % 2 === 0)
        setF(i2, 6, i2 % 2 === 0)
    }

    // alignment patterns (skip the three finder zones)
    var ap = ALIGNMENT[version]
    for (var a1 = 0; a1 < ap.length; a1++)
        for (var a2 = 0; a2 < ap.length; a2++) {
            var ar = ap[a1], ac = ap[a2]
            if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9)
                    || (ar >= size - 9 && ac <= 8))
                continue
            for (r = -2; r <= 2; r++)
                for (c = -2; c <= 2; c++)
                    setF(ar + r, ac + c,
                         Math.max(Math.abs(r), Math.abs(c)) !== 1)
        }

    // dark module
    setF(size - 8, 8, true)

    // reserve format info areas
    for (i2 = 0; i2 <= 8; i2++) {
        if (i2 !== 6) {
            reserved[8][i2] = true
            reserved[i2][8] = true
        }
    }
    for (i2 = 0; i2 < 8; i2++) {
        reserved[8][size - 1 - i2] = true
        reserved[size - 1 - i2][8] = true
    }

    // reserve version info (v >= 7)
    if (version >= 7) {
        for (i2 = 0; i2 < 6; i2++)
            for (var j2 = 0; j2 < 3; j2++) {
                reserved[i2][size - 11 + j2] = true
                reserved[size - 11 + j2][i2] = true
            }
    }

    // ---- place data bits (zigzag) ----
    var bitIdx = 0
    var totalBits = out.length * 8
    function nextBit() {
        if ((bitIdx >> 3) >= out.length)
            return false                          // remainder bits are 0
        var bit = (out[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1
        bitIdx++
        return bit === 1
    }

    var upward = true
    for (var col = size - 1; col > 0; col -= 2) {
        if (col === 6)
            col = 5                               // skip the vertical timing column
        for (var rowStep = 0; rowStep < size; rowStep++) {
            var row = upward ? size - 1 - rowStep : rowStep
            for (var k = 0; k < 2; k++) {
                var cc2 = col - k
                if (reserved[row][cc2])
                    continue
                m[row][cc2] = nextBit()
            }
        }
        upward = !upward
    }

    // ---- masking ----
    function maskFn(mask, rr, cc) {
        switch (mask) {
        case 0: return (rr + cc) % 2 === 0
        case 1: return rr % 2 === 0
        case 2: return cc % 3 === 0
        case 3: return (rr + cc) % 3 === 0
        case 4: return (Math.floor(rr / 2) + Math.floor(cc / 3)) % 2 === 0
        case 5: return (rr * cc) % 2 + (rr * cc) % 3 === 0
        case 6: return ((rr * cc) % 2 + (rr * cc) % 3) % 2 === 0
        default: return ((rr + cc) % 2 + (rr * cc) % 3) % 2 === 0
        }
    }

    function applyMask(mask) {
        for (var rr = 0; rr < size; rr++)
            for (var cc = 0; cc < size; cc++)
                if (!reserved[rr][cc] && maskFn(mask, rr, cc))
                    m[rr][cc] = !m[rr][cc]
    }

    function penalty() {
        var score = 0, rr, cc, run, last, i3
        // rule 1: runs of 5+ same-colour modules
        for (rr = 0; rr < size; rr++) {
            run = 1; last = m[rr][0]
            for (cc = 1; cc < size; cc++) {
                if (m[rr][cc] === last) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1; last = m[rr][cc]
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        for (cc = 0; cc < size; cc++) {
            run = 1; last = m[0][cc]
            for (rr = 1; rr < size; rr++) {
                if (m[rr][cc] === last) {
                    run++
                } else {
                    if (run >= 5) score += 3 + (run - 5)
                    run = 1; last = m[rr][cc]
                }
            }
            if (run >= 5) score += 3 + (run - 5)
        }
        // rule 2: 2x2 blocks
        for (rr = 0; rr < size - 1; rr++)
            for (cc = 0; cc < size - 1; cc++) {
                var v0 = m[rr][cc]
                if (v0 === m[rr][cc + 1] && v0 === m[rr + 1][cc]
                        && v0 === m[rr + 1][cc + 1])
                    score += 3
            }
        // rule 3: finder-lookalike patterns
        var pat1 = [true, false, true, true, true, false, true, false, false, false, false]
        var pat2 = [false, false, false, false, true, false, true, true, true, false, true]
        function matches(getter, start) {
            var okA = true, okB = true
            for (var q = 0; q < 11; q++) {
                if (getter(start + q) !== pat1[q]) okA = false
                if (getter(start + q) !== pat2[q]) okB = false
            }
            return okA || okB
        }
        for (rr = 0; rr < size; rr++)
            for (cc = 0; cc <= size - 11; cc++) {
                if (matches(function(x) { return m[rr][x] }, cc)) score += 40
                if (matches(function(x) { return m[x][rr] }, cc)) score += 40
            }
        // rule 4: dark/light balance
        var dark = 0
        for (rr = 0; rr < size; rr++)
            for (cc = 0; cc < size; cc++)
                if (m[rr][cc]) dark++
        var pct = dark * 100 / (size * size)
        score += Math.floor(Math.abs(pct - 50) / 5) * 10
        return score
    }

    // ---- format info: ECC M = 0b00, 15 bits with BCH(15,5) ----
    function formatBits(mask) {
        var data5 = (0x0 << 3) | mask               // level M -> 00
        var rem = data5
        for (var q = 0; q < 10; q++)
            rem = (rem << 1) ^ (((rem >> 9) & 1) * 0x537)
        return ((data5 << 10) | (rem & 0x3FF)) ^ 0x5412
    }

    function placeFormat(mask) {
        var bits = formatBits(mask)
        var i3
        for (i3 = 0; i3 <= 5; i3++)
            m[8][i3] = ((bits >> i3) & 1) === 1
        m[8][7] = ((bits >> 6) & 1) === 1
        m[8][8] = ((bits >> 7) & 1) === 1
        m[7][8] = ((bits >> 8) & 1) === 1
        for (i3 = 9; i3 <= 14; i3++)
            m[14 - i3][8] = ((bits >> i3) & 1) === 1
        // second copy
        for (i3 = 0; i3 <= 7; i3++)
            m[size - 1 - i3][8] = ((bits >> i3) & 1) === 1
        for (i3 = 8; i3 <= 14; i3++)
            m[8][size - 15 + i3] = ((bits >> i3) & 1) === 1
    }

    function placeVersion() {
        if (version < 7)
            return
        var rem = version
        for (var q = 0; q < 12; q++)
            rem = (rem << 1) ^ (((rem >> 11) & 1) * 0x1F25)
        var bits = (version << 12) | (rem & 0xFFF)
        for (var i3 = 0; i3 < 18; i3++) {
            var bit = ((bits >> i3) & 1) === 1
            var rr = Math.floor(i3 / 3)
            var cc = size - 11 + (i3 % 3)
            m[rr][cc] = bit
            m[cc][rr] = bit
        }
    }

    // try all 8 masks, keep the lowest penalty (what the standard wants)
    var bestMask = 0, bestScore = Infinity
    var snapshots = []
    for (var mk = 0; mk < 8; mk++) {
        applyMask(mk)
        placeFormat(mk)
        var s = penalty()
        if (s < bestScore) {
            bestScore = s
            bestMask = mk
        }
        applyMask(mk)                              // undo (XOR is symmetric)
        snapshots.push(null)
    }
    applyMask(bestMask)
    placeFormat(bestMask)
    placeVersion()

    return { size: size, version: version, modules: m }
}
