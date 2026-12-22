#!/usr/bin/env python3
"""
Reproducible 3D Sun, Shade, Canopy & Terrain Audit for Home Due Diligence.

Inputs:
  --parcel-json   Path to JSON with {"attributes": {...}, "geometry": {"rings": [...]}} in EPSG:3857
                  OR pass --lat <deg> --lon <deg> [--lot-w-ft 80 --lot-d-ft 125]
  --out-dir       Directory to write audit JSON, verification PNGs, and matched LiDAR DSM JPG
  --ridge-ft      Main house roof ridge height above center bare-earth grade (default: 26)
  --house-w-ft    House east-west footprint width in ft (default: 46)
  --house-d-ft    House north-south footprint depth in ft (default: 38)
  --lidar-layer   WA DNR wadnr_hillshade layer ID for DSM (default: 1041 = Cascades North WALI 2023)
  --cloud-annual  Local clear-sky/sunshine fraction annual (default: 0.42 for KBLI Bellingham)
  --cloud-dec     December sunshine fraction (default: 0.24 for KBLI)
  --cloud-eq      Equinox sunshine fraction (default: 0.34 for KBLI)
  --cloud-jun     June sunshine fraction (default: 0.50 for KBLI)

Run:
  uv run --no-project --with rasterio --with numpy --with pillow python3 sun_audit.py \
      --parcel-json /tmp/parcel.json --out-dir /tmp/sun_out
"""
import argparse, base64, json, math, os, subprocess, urllib.parse, xml.etree.ElementTree as ET
import numpy as np
import rasterio
from rasterio.windows import from_bounds
from rasterio.warp import transform_bounds, reproject, Resampling
from PIL import Image, ImageDraw

FT = 3.28084


def latlon_to_3857(lat, lon):
    x = lon * 20037508.34 / 180.0
    y = math.log(math.tan((90.0 + lat) * math.pi / 360.0)) / (math.pi / 180.0)
    y = y * 20037508.34 / 180.0
    return x, y


def epsg3857_to_latlon(x, y):
    lon = x * 180.0 / 20037508.34
    lat = math.degrees(math.atan(math.sinh(y * math.pi / 20037508.34)))
    return lat, lon


def latlon_to_quadkey(lat, lon, z=9):
    sin_lat = math.sin(lat * math.pi / 180.0)
    x = ((lon + 180.0) / 360.0) * (2**z)
    y = (0.5 - math.log((1 + sin_lat) / (1 - sin_lat)) / (4 * math.pi)) * (2**z)
    tx, ty = int(x), int(y)
    qk = ""
    for i in range(z, 0, -1):
        d = 0
        m = 1 << (i - 1)
        if tx & m:
            d += 1
        if ty & m:
            d += 2
        qk += str(d)
    return qk


def audit_osm(lat0, lon0):
    dlon, dlat = 0.0020, 0.0014  # ~300m x 310m box
    bbox = f"{lon0 - dlon:.6f},{lat0 - dlat:.6f},{lon0 + dlon:.6f},{lat0 + dlat:.6f}"
    try:
        xml_txt = subprocess.check_output(
            [
                "curl", "-fsSL", "--max-time", "25",
                "-A", "home-due-diligence-audit/1.0",
                f"https://api.openstreetmap.org/api/0.6/map?bbox={bbox}",
            ],
            text=True,
        )
        root = ET.fromstring(xml_txt)
        trees, hedges, bldgs, bldgs_h = 0, 0, 0, 0
        for el in list(root.findall("node")) + list(root.findall("way")):
            tags = {t.attrib["k"]: t.attrib["v"] for t in el.findall("tag")}
            if not tags:
                continue
            if tags.get("natural") in ("tree", "wood", "tree_row", "scrub") or tags.get("landuse") == "forest":
                trees += 1
            if tags.get("barrier") == "hedge":
                hedges += 1
            if "building" in tags:
                bldgs += 1
                if any(k in tags for k in ("height", "building:levels", "roof:height")):
                    bldgs_h += 1
        return {"ok": True, "bbox": bbox, "trees_woods": trees, "hedges": hedges, "buildings": bldgs, "buildings_with_height": bldgs_h}
    except Exception as e:
        return {"ok": False, "error": str(e)}


def solar_pos(lat0, lon0, doy, local_std_hour, tz_offset=-8.0):
    gamma = 2.0 * math.pi / 365.0 * (doy - 1 + (local_std_hour - 12.0) / 24.0)
    eqtime = 229.18 * (
        0.000075 + 0.001868 * math.cos(gamma) - 0.032077 * math.sin(gamma)
        - 0.014615 * math.cos(2 * gamma) - 0.040849 * math.sin(2 * gamma)
    )
    decl = (
        0.006918 - 0.399912 * math.cos(gamma) + 0.070257 * math.sin(gamma)
        - 0.006758 * math.cos(2 * gamma) + 0.000907 * math.sin(2 * gamma)
        - 0.002697 * math.cos(3 * gamma) + 0.00148 * math.sin(3 * gamma)
    )
    time_offset = eqtime + 4.0 * lon0 - 60.0 * tz_offset
    tst = local_std_hour * 60.0 + time_offset
    ha = math.radians((tst / 4.0) - 180.0)
    phi = math.radians(lat0)
    sin_alt = max(-1.0, min(1.0, math.sin(phi) * math.sin(decl) + math.cos(phi) * math.cos(decl) * math.cos(ha)))
    alt = math.asin(sin_alt)
    cos_az = max(-1.0, min(1.0, (math.sin(decl) - math.sin(phi) * sin_alt) / (math.cos(phi) * math.cos(alt) + 1e-12)))
    az = math.acos(cos_az)
    if ha > 0:
        az = 2.0 * math.pi - az
    return math.degrees(alt), math.degrees(az)


def fmt_hr(h, dst=False):
    if h is None:
        return "None"
    hh = h + (1.0 if dst else 0.0)
    H = int(hh)
    M = int(round((hh - H) * 60))
    if M == 60:
        H += 1
        M = 0
    ap = "AM" if H < 12 else "PM"
    return f"{H % 12 or 12}:{M:02d} {ap}"


def curl_retry(url, out_path, max_time=35, tries=3):
    import time
    last = None
    for i in range(tries):
        try:
            subprocess.check_call(["curl", "-4", "-fsSL", "--max-time", str(max_time), url, "-o", out_path])
            return
        except Exception as e:
            last = e
            time.sleep(1.5 * (i + 1))
    raise last


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--parcel-json", help="Parcel JSON with geometry.rings in EPSG:3857")
    ap.add_argument("--lat", type=float)
    ap.add_argument("--lon", type=float)
    ap.add_argument("--lot-w-ft", type=float, default=80.0)
    ap.add_argument("--lot-d-ft", type=float, default=125.0)
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--ridge-ft", type=float, default=26.0)
    ap.add_argument("--house-w-ft", type=float, default=46.0)
    ap.add_argument("--house-d-ft", type=float, default=38.0)
    ap.add_argument("--house-dx-ft", type=float, default=0.0, help="House center East offset from parcel center (ft)")
    ap.add_argument("--house-dy-ft", type=float, default=0.0, help="House center North offset from parcel center (ft)")
    ap.add_argument("--lidar-layer", type=int, default=1041, help="WA DNR wadnr_hillshade layer (1041 = 2023 DSM)")
    ap.add_argument("--lidar-half-ft", type=float, default=200.0, help="Half-width in ground feet for exported LiDAR DSM JPG")
    ap.add_argument("--cloud-dec", type=float, default=0.24)
    ap.add_argument("--cloud-eq", type=float, default=0.34)
    ap.add_argument("--cloud-jun", type=float, default=0.50)
    args = ap.parse_args()

    os.makedirs(args.out_dir, exist_ok=True)
    rings = None
    if args.parcel_json:
        with open(args.parcel_json) as f:
            p = json.load(f)
        rings = p["geometry"]["rings"][0]
        xs = [pt[0] for pt in rings]
        ys = [pt[1] for pt in rings]
        cx, cy = sum(xs) / len(xs), sum(ys) / len(ys)
        lat0, lon0 = epsg3857_to_latlon(cx, cy)
    else:
        lat0, lon0 = args.lat, args.lon
        cx, cy = latlon_to_3857(lat0, lon0)

    cos_lat = math.cos(math.radians(lat0))
    merc_per_ft = 0.3048 / cos_lat
    if rings is None:
        hw = (args.lot_w_ft / 2.0) * merc_per_ft
        hd = (args.lot_d_ft / 2.0) * merc_per_ft
        rings = [[cx - hw, cy - hd], [cx + hw, cy - hd], [cx + hw, cy + hd], [cx - hw, cy + hd], [cx - hw, cy - hd]]
        xs = [pt[0] for pt in rings]
        ys = [pt[1] for pt in rings]

    lot_w_ft = (max(xs) - min(xs)) / merc_per_ft
    lot_d_ft = (max(ys) - min(ys)) / merc_per_ft
    # House center in EPSG:3857
    hcx = cx + args.house_dx_ft * merc_per_ft
    hcy = cy + args.house_dy_ft * merc_per_ft

    print(f"Target: lat={lat0:.6f}, lon={lon0:.6f} | parcel bbox={lot_w_ft:.1f}' E-W x {lot_d_ft:.1f}' N-S")

    # 1. Live OpenStreetMap audit
    osm = audit_osm(lat0, lon0)
    print("OSM 300m audit:", osm)

    # 2. Fetch Meta/WRI 1m Canopy Height Model (CHM) COG window +-260m Mercator (~+-560 ft ground)
    qk9 = latlon_to_quadkey(lat0, lon0, 9)
    chm_url = f"/vsicurl/https://dataforgood-fb-data.s3.amazonaws.com/forests/v1/alsgedi_global_v6_float/chm/{qk9}.tif"
    r_near = 260.0
    chm_tif = os.path.join(args.out_dir, "chm_1m.tif")
    with rasterio.open(chm_url) as src:
        b = transform_bounds("EPSG:3857", src.crs, hcx - r_near, hcy - r_near, hcx + r_near, hcy + r_near)
        win = from_bounds(*b, transform=src.transform)
        chm_raw = src.read(1, window=win).astype(np.float32)
        meta = src.meta.copy()
        meta.update({"height": chm_raw.shape[0], "width": chm_raw.shape[1], "transform": src.window_transform(win), "dtype": "float32", "driver": "GTiff"})
        with rasterio.open(chm_tif, "w", **meta) as dst:
            dst.write(chm_raw, 1)

    # 3. Fetch USGS 3DEP 1m Near-Field DTM (+-260m Mercator) & Far-Field DTM (+-12km Mercator)
    dtm_near_tif = os.path.join(args.out_dir, "dtm_near.tif")
    u_near = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?" + urllib.parse.urlencode({
        "bbox": f"{hcx - r_near},{hcy - r_near},{hcx + r_near},{hcy + r_near}",
        "bboxSR": 3857, "imageSR": 3857, "size": "520,520", "format": "tiff", "pixelType": "F32", "f": "image"
    })
    curl_retry(u_near, dtm_near_tif, max_time=35, tries=3)

    r_far = 12000.0
    dtm_far_tif = os.path.join(args.out_dir, "dtm_far.tif")
    u_far = "https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?" + urllib.parse.urlencode({
        "bbox": f"{hcx - r_far},{hcy - r_far},{hcx + r_far},{hcy + r_far}",
        "bboxSR": 3857, "imageSR": 3857, "size": "360,360", "format": "tiff", "pixelType": "F32", "f": "image"
    })
    curl_retry(u_far, dtm_far_tif, max_time=35, tries=3)

    # 4. Export WA DNR 2023 LiDAR DSM Hillshade with red parcel overlay
    r_lid = args.lidar_half_ft * merc_per_ft
    lidar_png = os.path.join(args.out_dir, "lidar_dsm_raw.png")
    lidar_jpg = os.path.join(args.out_dir, "lidar_dsm_parcel.jpg")
    u_lid = "https://lidarportal.dnr.wa.gov/arcgis/rest/services/lidar/wadnr_hillshade/MapServer/export?" + urllib.parse.urlencode({
        "bbox": f"{cx - r_lid},{cy - r_lid},{cx + r_lid},{cy + r_lid}",
        "bboxSR": 3857, "imageSR": 3857, "size": "800,800", "layers": f"show:{args.lidar_layer}", "format": "png", "f": "image"
    })
    lidar_ok = False
    try:
        curl_retry(u_lid, lidar_png, max_time=35, tries=3)
        im = Image.open(lidar_png).convert("RGB")
        draw = ImageDraw.Draw(im)
        poly = [((px - (cx - r_lid)) / (2 * r_lid) * 800.0, ((cy + r_lid) - py) / (2 * r_lid) * 800.0) for px, py in rings]
        draw.polygon(poly, outline=(210, 62, 42), width=4)
        im.save(lidar_jpg, quality=86)
        lidar_ok = True
    except Exception as e:
        print("LiDAR hillshade export warning:", e)

    # 5. Load & align rasters in feet
    with rasterio.open(dtm_near_tif) as dsrc:
        dtm_near = dsrc.read(1).astype(np.float32) * FT
        tf_n, crs_n = dsrc.transform, dsrc.crs
        Hn, Wn = dtm_near.shape
    chm_near = np.zeros((Hn, Wn), dtype=np.float32)
    with rasterio.open(chm_tif) as csrc:
        reproject(rasterio.band(csrc, 1), chm_near, src_transform=csrc.transform, src_crs=csrc.crs,
                  dst_transform=tf_n, dst_crs=crs_n, resampling=Resampling.bilinear)
    chm_near = np.maximum(0.0, chm_near) * FT
    with rasterio.open(dtm_far_tif) as fsrc:
        dtm_far = fsrc.read(1).astype(np.float32) * FT
        tf_f = fsrc.transform
        Hf, Wf = dtm_far.shape

    rn, cn = np.mgrid[0:Hn, 0:Wn]
    px_m = tf_n.c + (cn + 0.5) * tf_n.a
    py_m = tf_n.f + (rn + 0.5) * tf_n.e
    nx_ft = (px_m - hcx) / merc_per_ft
    ny_ft = (py_m - hcy) / merc_per_ft

    rf, cf = np.mgrid[0:Hf, 0:Wf]
    fx_ft = ((tf_f.c + (cf + 0.5) * tf_f.a) - hcx) / merc_per_ft
    fy_ft = ((tf_f.f + (rf + 0.5) * tf_f.e) - hcy) / merc_per_ft

    def dtm_at(eft, nft):
        c = max(0, min(Wn - 1, int(round((hcx + eft * merc_per_ft - tf_n.c) / tf_n.a - 0.5))))
        r = max(0, min(Hn - 1, int(round((hcy + nft * merc_per_ft - tf_n.f) / tf_n.e - 0.5))))
        return float(dtm_near[r, c])

    z0 = dtm_at(0, 0)

    # On-lot canopy calculation (exact point-in-polygon using matplotlib-free ray casting on parcel bbox/polygon)
    def points_in_poly(px_arr, py_arr, poly_pts):
        inside = np.zeros(px_arr.shape, dtype=bool)
        n_pts = len(poly_pts)
        for i in range(n_pts):
            x1, y1 = poly_pts[i]
            x2, y2 = poly_pts[(i + 1) % n_pts]
            cond = ((y1 > py_arr) != (y2 > py_arr)) & (px_arr < (x2 - x1) * (py_arr - y1) / ((y2 - y1) + 1e-12) + x1)
            inside ^= cond
        return inside

    in_parcel = points_in_poly(px_m, py_m, rings)
    pix_sf = abs(tf_n.a / merc_per_ft) * abs(tf_n.e / merc_per_ft)
    parcel_area_sf = float(in_parcel.sum() * pix_sf)
    canopy_on_lot_sf = float((in_parcel & (chm_near >= 10.0)).sum() * pix_sf)

    # House massing & clean CHM
    hw, hd = args.house_w_ft / 2.0, args.house_d_ft / 2.0
    bldg = np.zeros_like(dtm_near)
    hm = (np.abs(nx_ft) <= hw) & (np.abs(ny_ft) <= hd)
    bldg[hm] = np.maximum(0.0, (z0 + args.ridge_ft) - dtm_near[hm])

    chm_clean = chm_near.copy()
    chm_clean[(np.abs(nx_ft) <= hw + 2) & (np.abs(ny_ft) <= hd + 2)] = 0.0
    dsm_notrees = dtm_near + bldg
    dsm_full = dtm_near + np.maximum(bldg, chm_clean)

    def horizon(ox, oy, oz, surf, min_r=6.0):
        horiz = np.zeros(360, dtype=np.float32)
        dx, dy = nx_ft - ox, ny_ft - oy
        dist = np.hypot(dx, dy)
        m = (dist >= min_r) & (dist <= 540.0)
        az = (np.degrees(np.arctan2(dx[m], dy[m])) + 360.0) % 360.0
        ang = np.degrees(np.arctan2(surf[m] - oz, dist[m]))
        np.maximum.at(horiz, np.floor(az).astype(np.int32) % 360, ang)
        fdx, fdy = fx_ft - ox, fy_ft - oy
        fdist = np.hypot(fdx, fdy)
        fm = (fdist > 530.0) & (fdist <= 25000.0)
        faz = (np.degrees(np.arctan2(fdx[fm], fdy[fm])) + 360.0) % 360.0
        curv = (fdist[fm] ** 2) / (2.0 * 20902231.0)
        fang = np.degrees(np.arctan2(dtm_far[fm] - curv - oz, fdist[fm]))
        np.maximum.at(horiz, np.floor(faz).astype(np.int32) % 360, fang)
        return horiz

    # Standard 7-zone ray-trace
    sy_off = -max(hd + 20.0, 35.0)
    ny_off = +max(hd + 20.0, 35.0)
    zones_spec = [
        ("open",     "Open Horizon (0°)",                 0,  0,         z0 + args.ridge_ft + 1, None,        0.0,  None),
        ("osm_roof", "Roof · 0 OSM Trees (Sunscore)",     0,  0,         z0 + args.ridge_ft + 1, dsm_notrees, max(hw, hd) + 6, None),
        ("roof",     "Roof Peak · Real 1m Canopy",        0,  0,         z0 + args.ridge_ft + 1, dsm_full,    max(hw, hd) + 6, None),
        ("swall",    "South Main Wall / Deck",            0, -(hd + 2),  z0 + 10.0,              dsm_full,    5.0,  (90, 270)),
        ("syard",    "South Yard (Ground Level)",         0, sy_off,     dtm_at(0, sy_off) + 5,  dsm_full,    5.0,  None),
        ("nyard",    "North Yard (Ground Level)",         0, ny_off,     dtm_at(0, ny_off) + 5,  dsm_full,    5.0,  None),
        ("nwall",    "North Facade / Porch",              0, +(hd + 2),  z0 + 10.0,              dsm_full,    5.0,  "north"),
    ]

    hours = np.arange(3.5, 21.5, 1.0 / 12.0)
    ann_days = list(range(1, 366, 5))

    def eval_day(doy, prof, constraint):
        lit, fh, lh = 0, None, None
        for h in hours:
            alt, az = solar_pos(lat0, lon0, doy, h)
            if alt <= 0.5:
                continue
            if constraint == "north":
                if 90 <= az <= 270:
                    continue
            elif isinstance(constraint, tuple):
                if not (constraint[0] <= az <= constraint[1]):
                    continue
            if alt > prof[int(round(az)) % 360]:
                lit += 1
                if fh is None:
                    fh = h
                lh = h
        return lit / 12.0, fh, lh

    open_ann = sum(eval_day(d, np.zeros(360), None)[0] for d in ann_days) / len(ann_days)
    terr_only = horizon(0, 0, z0 + 5.0, dtm_near, min_r=15.0)

    # Directional canopy summary (8 sectors)
    dist_all = np.hypot(nx_ft, ny_ft)
    az_all = (np.degrees(np.arctan2(nx_ft, ny_ft)) + 360.0) % 360.0
    sectors = {}
    for sname, a1, a2 in [("N",337.5,22.5),("NE",22.5,67.5),("E",67.5,112.5),("SE",112.5,157.5),
                          ("S",157.5,202.5),("SW",202.5,247.5),("W",247.5,292.5),("NW",292.5,337.5)]:
        am = ((az_all >= a1) | (az_all < a2)) if a1 > a2 else ((az_all >= a1) & (az_all < a2))
        m_close = am & (dist_all >= 25) & (dist_all < 120)
        m_mid = am & (dist_all >= 120) & (dist_all < 360)
        sectors[sname] = {
            "max_chm_25_120ft": round(float(np.max(chm_clean[m_close])) if m_close.any() else 0.0, 1),
            "p95_chm_25_120ft": round(float(np.percentile(chm_clean[m_close], 95)) if m_close.any() else 0.0, 1),
            "max_chm_120_360ft": round(float(np.max(chm_clean[m_mid])) if m_mid.any() else 0.0, 1),
        }

    # N-S and E-W bare-earth + canopy profiles every 25 ft for 1:1 cross-sections
    ns_profile = [{"n_ft": d, "dtm_ft": round(dtm_at(0, d), 1), "chm_ft": round(float(chm_near[max(0,min(Hn-1,int(round((hcy+d*merc_per_ft-tf_n.f)/tf_n.e-0.5)))), max(0,min(Wn-1,int(round((hcx-tf_n.c)/tf_n.a-0.5))))]), 1)} for d in range(-200, 205, 20)]
    ew_profile = [{"e_ft": d, "dtm_ft": round(dtm_at(d, 0), 1), "chm_ft": round(float(chm_near[max(0,min(Hn-1,int(round((hcy-tf_n.f)/tf_n.e-0.5)))), max(0,min(Wn-1,int(round((hcx+d*merc_per_ft-tf_n.c)/tf_n.a-0.5))))]), 1)} for d in range(-200, 205, 20)]

    zones_out = {}
    horiz_10 = {"az": list(range(50, 315, 10)), "terrain": [round(float(np.max(terr_only[a:a+5])), 1) for a in range(50, 315, 10)]}
    for key, label, ox, oy, oz, surf, min_r, constraint in zones_spec:
        prof = np.zeros(360, dtype=np.float32) if surf is None else horizon(ox, oy, oz, surf, min_r=min_r)
        if key != "open":
            if constraint == "north":
                h10 = [70.0 if (90 <= a <= 270) else round(float(np.max(prof[a:a+5])), 1) for a in range(50, 315, 10)]
            elif isinstance(constraint, tuple):
                h10 = [70.0 if (a < constraint[0] or a > constraint[1]) else round(float(np.max(prof[a:a+5])), 1) for a in range(50, 315, 10)]
            else:
                h10 = [round(float(np.max(prof[a:a+5])), 1) for a in range(50, 315, 10)]
            horiz_10[key] = h10
        dec_h, dec_s, dec_e = eval_day(355, prof, constraint)
        eq_h, eq_s, eq_e = eval_day(79, prof, constraint)
        jun_h, jun_s, jun_e = eval_day(172, prof, constraint)
        ann_h = sum(eval_day(d, prof, constraint)[0] for d in ann_days) / len(ann_days)
        pct = 100.0 * ann_h / open_ann
        zones_out[key] = {
            "label": label, "ann_hr": round(ann_h, 2), "pct_open": round(pct, 1),
            "dec21": {"clear_hr": round(dec_h, 2), "cloud_hr": round(dec_h * args.cloud_dec, 2), "window": f"{fmt_hr(dec_s, False)}–{fmt_hr(dec_e, False)}" if dec_s else "None"},
            "equinox": {"clear_hr": round(eq_h, 2), "cloud_hr": round(eq_h * args.cloud_eq, 2), "window": f"{fmt_hr(eq_s, True)}–{fmt_hr(eq_e, True)}" if eq_s else "None"},
            "jun21": {"clear_hr": round(jun_h, 2), "cloud_hr": round(jun_h * args.cloud_jun, 2), "window": f"{fmt_hr(jun_s, True)}–{fmt_hr(jun_e, True)}" if jun_s else "None"},
        }
        print(f"  {label:34s} | Dec:{dec_h:4.1f}h | Eq:{eq_h:4.1f}h | Jun:{jun_h:4.1f}h | Ann:{ann_h:4.1f}h ({pct:3.0f}%)")

    # Compact solar arcs at this exact lat/lon
    arcs = {}
    for ak, doy in [("winter", 355), ("equinox", 79), ("summer", 172)]:
        pts = []
        for h in np.arange(4.0, 21.0, 0.5):
            alt, az = solar_pos(lat0, lon0, doy, h)
            if alt >= 0:
                pts.append([round(az, 1), round(alt, 1)])
        arcs[ak] = pts

    report = {
        "location": {"lat": round(lat0, 6), "lon": round(lon0, 6), "dtm_center_ft": round(z0, 1),
                     "lot_w_ft": round(lot_w_ft, 1), "lot_d_ft": round(lot_d_ft, 1),
                     "parcel_area_sf": round(parcel_area_sf), "on_lot_canopy_sf": round(canopy_on_lot_sf),
                     "on_lot_canopy_pct": round(100.0 * canopy_on_lot_sf / max(1.0, parcel_area_sf), 1),
                     "chm_quadkey": qk9, "lidar_dsm_jpg": lidar_jpg if lidar_ok else None},
        "osm": osm, "sectors": sectors, "zones": zones_out, "horizon_10deg": horiz_10,
        "sun_arcs": arcs, "ns_profile": ns_profile, "ew_profile": ew_profile,
    }
    out_json = os.path.join(args.out_dir, "sun_audit.json")
    with open(out_json, "w") as f:
        json.dump(report, f, indent=2)
    print(f"\nOn-lot canopy (>=10ft): ~{canopy_on_lot_sf:.0f} sf / {parcel_area_sf:.0f} sf ({report['location']['on_lot_canopy_pct']}%)")
    print(f"Wrote {out_json}")


if __name__ == "__main__":
    main()
