.pragma library

// ---------------------------------------------------------------------------
// WorldMap.js — real map engine for the OOBE language page.
//
// Decodes the embedded Natural Earth 110m TopoJSON (WorldData.js) into pixel
// space rings, projects them equirectangularly and answers point-in-country
// queries, so clicking the map selects an actual country — not a dot grid.
// ---------------------------------------------------------------------------

// Latitude window: crop the empty poles so the map fills its frame.
var TOP_LAT = 84
var BOT_LAT = -58

// ISO 3166-1 numeric id (as used by world-atlas) -> country code, for every
// country the language picker offers. Name fallbacks below cover datasets
// that spell things differently.
var ISO_NUMERIC = {
    840: "us", 826: "gb", 372: "ie", 724: "es", 484: "mx", 76: "br",
    250: "fr", 276: "de", 380: "it", 528: "nl", 616: "pl", 752: "se",
    578: "no", 208: "dk", 246: "fi", 203: "cz", 348: "hu", 642: "ro",
    300: "gr", 804: "ua", 643: "ru", 792: "tr", 682: "sa", 376: "il",
    364: "ir", 356: "in", 50: "bd", 392: "jp", 410: "kr", 156: "cn",
    158: "tw", 704: "vn", 764: "th", 360: "id", 458: "my", 608: "ph",
    404: "ke", 710: "za", 231: "et", 566: "ng", 36: "au", 554: "nz"
}

var NAME_TO_CC = {
    "United States of America": "us", "United States": "us",
    "United Kingdom": "gb", "Ireland": "ie", "Spain": "es", "Mexico": "mx",
    "Brazil": "br", "France": "fr", "Germany": "de", "Italy": "it",
    "Netherlands": "nl", "Poland": "pl", "Sweden": "se", "Norway": "no",
    "Denmark": "dk", "Finland": "fi", "Czechia": "cz", "Czech Republic": "cz",
    "Hungary": "hu", "Romania": "ro", "Greece": "gr", "Ukraine": "ua",
    "Russia": "ru", "Turkey": "tr", "Saudi Arabia": "sa", "Israel": "il",
    "Iran": "ir", "India": "in", "Bangladesh": "bd", "Japan": "jp",
    "South Korea": "kr", "Korea": "kr", "China": "cn", "Taiwan": "tw",
    "Vietnam": "vn", "Thailand": "th", "Indonesia": "id", "Malaysia": "my",
    "Philippines": "ph", "Kenya": "ke", "South Africa": "za",
    "Ethiopia": "et", "Nigeria": "ng", "Australia": "au", "New Zealand": "nz"
}

// Equirectangular projection of one lon/lat pair into a W x H frame.
function projectX(lon, W) {
    return (lon + 180) / 360 * W
}

function projectY(lat, H) {
    return (TOP_LAT - lat) / (TOP_LAT - BOT_LAT) * H
}

// Full decode: quantized delta arcs -> absolute degrees -> projected pixels.
// Returns { list: [country], byCC: {cc: country} } where each country is
//   { cc, name, polys: [ { rings: [ [[x,y]..] ], bbox: {x0,y0,x1,y1} } ],
//     bbox: {x0,y0,x1,y1} }
function decode(topo, W, H) {
    var tr = topo.transform
    var sx = tr ? tr.scale[0] : 1, sy = tr ? tr.scale[1] : 1
    var tx = tr ? tr.translate[0] : 0, ty = tr ? tr.translate[1] : 0

    // 1. de-quantize every arc into absolute lon/lat pairs
    var arcs = []
    for (var a = 0; a < topo.arcs.length; a++) {
        var src = topo.arcs[a]
        var x = 0, y = 0
        var out = []
        for (var p = 0; p < src.length; p++) {
            x += src[p][0]
            y += src[p][1]
            out.push([x * sx + tx, y * sy + ty])
        }
        arcs.push(out)
    }

    // 2. stitch an arc-index list into one closed pixel ring
    function ringPixels(arcIdxs) {
        var pts = []
        for (var i = 0; i < arcIdxs.length; i++) {
            var idx = arcIdxs[i]
            var rev = idx < 0
            var arc = arcs[rev ? ~idx : idx]
            for (var k = 0; k < arc.length; k++) {
                var pt = arc[rev ? arc.length - 1 - k : k]
                if (pts.length > 0 && pts[pts.length - 1][0] === projectX(pt[0], W)
                        && pts[pts.length - 1][1] === projectY(pt[1], H))
                    continue                    // drop the shared join point
                pts.push([projectX(pt[0], W), projectY(pt[1], H)])
            }
        }
        return pts
    }

    function bboxOf(rings) {
        var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9
        for (var r = 0; r < rings.length; r++) {
            var ring = rings[r]
            for (var i = 0; i < ring.length; i++) {
                if (ring[i][0] < x0) x0 = ring[i][0]
                if (ring[i][0] > x1) x1 = ring[i][0]
                if (ring[i][1] < y0) y0 = ring[i][1]
                if (ring[i][1] > y1) y1 = ring[i][1]
            }
        }
        return { x0: x0, y0: y0, x1: x1, y1: y1 }
    }

    // 3. walk the country geometries
    var list = []
    var byCC = {}
    var geoms = topo.objects.countries.geometries
    for (var g = 0; g < geoms.length; g++) {
        var geo = geoms[g]
        var name = (geo.properties && geo.properties.name) ? geo.properties.name : ""
        if (name === "Antarctica")
            continue                             // cropped out of the window
        var cc = ISO_NUMERIC[parseInt(geo.id)] || NAME_TO_CC[name] || ""

        // normalize to: polys = [ [outerRing, hole, ...], ... ]
        var polyArcs
        if (geo.type === "Polygon")
            polyArcs = [geo.arcs]
        else if (geo.type === "MultiPolygon")
            polyArcs = geo.arcs
        else
            continue                             // points/lines: not land

        var polys = []
        var anyRing = false
        for (var pi = 0; pi < polyArcs.length; pi++) {
            var rings = []
            for (var ri = 0; ri < polyArcs[pi].length; ri++) {
                var ring = ringPixels(polyArcs[pi][ri])
                if (ring.length >= 3) {
                    rings.push(ring)
                    anyRing = true
                }
            }
            if (rings.length > 0)
                polys.push({ rings: rings, bbox: bboxOf(rings) })
        }
        if (!anyRing)
            continue

        var flat = []
        for (var q = 0; q < polys.length; q++)
            flat = flat.concat(polys[q].rings)
        var country = { cc: cc, name: name, polys: polys, bbox: bboxOf(flat) }
        list.push(country)
        if (cc)
            byCC[cc] = country
    }
    return { list: list, byCC: byCC }
}

// Ray-cast: is pixel (x,y) inside one closed ring?
function inRing(ring, x, y) {
    var inside = false
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        var xi = ring[i][0], yi = ring[i][1]
        var xj = ring[j][0], yj = ring[j][1]
        if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi))
            inside = !inside
    }
    return inside
}

// Which country owns this pixel? Outer rings include, holes exclude.
function hitTest(decodeMap, x, y) {
    var list = decodeMap.list
    for (var c = 0; c < list.length; c++) {
        var country = list[c]
        var bb = country.bbox
        if (x < bb.x0 || x > bb.x1 || y < bb.y0 || y > bb.y1)
            continue
        for (var p = 0; p < country.polys.length; p++) {
            var poly = country.polys[p]
            var pb = poly.bbox
            if (x < pb.x0 || x > pb.x1 || y < pb.y0 || y > pb.y1)
                continue
            if (!inRing(poly.rings[0], x, y))
                continue
            var inHole = false
            for (var h = 1; h < poly.rings.length; h++) {
                if (inRing(poly.rings[h], x, y)) {
                    inHole = true
                    break
                }
            }
            if (!inHole)
                return country
        }
    }
    return null
}
