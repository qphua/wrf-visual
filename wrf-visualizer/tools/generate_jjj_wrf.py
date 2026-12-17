#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成一份「京津冀区域」的 WRF 风格测试输出文件（NetCDF classic / CDF-1）。

特点：
  * 遵循 WRF 输出约定：维度名、变量属性（units/description/coordinates/stagger）、
    全局属性（TITLE/MAP_PROJ/CEN_LAT/DX 等）、Arakawa C 交错网格的 U/V。
  * 区域约 35°N~43°N、112°E~121°E，覆盖北京、天津、河北，
    地形含燕山、太行山与华北平原，气象场包含城市热岛、锋面降水、低压环流等。
  * 纯标准库实现，不依赖 numpy / netCDF4。

用法：
  python tools/generate_jjj_wrf.py [输出路径]
默认输出：../data/wrfout_d01_2026-11-21_00:00:00
"""

import math
import os
import struct
import sys
from array import array

# ---------------------------------------------------------------- NetCDF 常量
NC_BYTE, NC_CHAR, NC_SHORT, NC_INT, NC_FLOAT, NC_DOUBLE = 1, 2, 3, 4, 5, 6
NC_DIMENSION, NC_VARIABLE, NC_ATTRIBUTE = 10, 11, 12
BYTES = {NC_BYTE: 1, NC_CHAR: 1, NC_SHORT: 2, NC_INT: 4, NC_FLOAT: 4, NC_DOUBLE: 8}


def _pad4(data: bytes) -> bytes:
    return data + b"\x00" * ((4 - len(data) % 4) % 4)


def _nc_name(s: str) -> bytes:
    raw = s.encode("ascii")
    return struct.pack(">I", len(raw)) + _pad4(raw)


def _nc_attr(name, typ, values) -> bytes:
    if typ == NC_CHAR:
        if isinstance(values, str):
            raw = values.encode("ascii")
        else:
            raw = bytes(values)
        n = len(raw)
    elif typ == NC_INT:
        vals = values if isinstance(values, (list, tuple)) else [values]
        raw = b"".join(struct.pack(">i", int(v)) for v in vals)
        n = len(vals)
    else:  # NC_FLOAT
        vals = values if isinstance(values, (list, tuple)) else [values]
        raw = b"".join(struct.pack(">f", float(v)) for v in vals)
        n = len(vals)
    return _nc_name(name) + struct.pack(">II", typ, n) + _pad4(raw)


def _floats_bytes(values) -> bytes:
    a = array("f", values)
    if sys.byteorder != "big":
        a.byteswap()
    return a.tobytes()


def _chars_bytes(values) -> bytes:
    return b"".join(bytes([ord(c)]) if isinstance(c, str) else bytes([c]) for c in values)


class NetCDFWriter:
    """最小 NetCDF classic (CDF-1) 写入器，仅支持非记录变量。"""

    def __init__(self):
        self.dims = []       # [(name, size)]
        self.gatts = []      # [(name, typ, values)]
        self.vars = []       # [dict]

    def dim(self, name, size):
        self.dims.append((name, size))
        return self

    def gatt(self, name, value):
        typ = NC_CHAR if isinstance(value, str) else (NC_INT if isinstance(value, int) else NC_FLOAT)
        self.gatts.append((name, typ, value))
        return self

    def var(self, name, typ, dims, attrs, data):
        self.vars.append(dict(name=name, typ=typ, dims=dims, attrs=attrs, data=data))
        return self

    def _header(self, offsets):
        out = bytearray(b"CDF\x01" + struct.pack(">I", 0))  # 0 个记录
        # 维度
        out += struct.pack(">II", NC_DIMENSION, len(self.dims))
        for name, size in self.dims:
            out += _nc_name(name) + struct.pack(">I", size)
        # 全局属性
        out += struct.pack(">II", NC_ATTRIBUTE if self.gatts else 0, len(self.gatts))
        for a in self.gatts:
            out += _nc_attr(*a)
        # 变量
        out += struct.pack(">II", NC_VARIABLE if self.vars else 0, len(self.vars))
        dim_index = {d[0]: i for i, d in enumerate(self.dims)}
        for i, v in enumerate(self.vars):
            out += _nc_name(v["name"])
            out += struct.pack(">I", len(v["dims"]))
            out += b"".join(struct.pack(">I", dim_index[d]) for d in v["dims"])
            out += struct.pack(">II", NC_ATTRIBUTE if v["attrs"] else 0, len(v["attrs"]))
            for a in v["attrs"]:
                out += _nc_attr(*a)
            out += struct.pack(">III", v["typ"], v["size"], offsets[i])
        return bytes(out)

    def write(self, path):
        dim_index = {d[0]: i for i, d in enumerate(self.dims)}
        for v in self.vars:
            v["size"] = len(v["data"]) * BYTES[v["typ"]]
        base = len(self._header([0] * len(self.vars)))
        offsets, cur = [], base
        for v in self.vars:
            offsets.append(cur)
            cur += v["size"] + ((4 - v["size"] % 4) % 4)
        header = self._header(offsets)
        assert len(header) == base, "header size mismatch"
        with open(path, "wb") as f:
            f.write(header)
            for v in self.vars:
                if v["typ"] == NC_CHAR:
                    f.write(_pad4(_chars_bytes(v["data"])))
                else:
                    f.write(_pad4(_floats_bytes(v["data"])))
        return os.path.getsize(path)


# ---------------------------------------------------------------- 区域与网格
NX, NY, NZ, NT = 120, 90, 6, 9           # 东西、南北、垂直层、时间步
DX = DY = 5000.0                          # 5 km 分辨率 → 600 km × 450 km
HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24]

CITIES = [  # (名称, 纬度, 经度, 强度)
    ("北京", 39.90, 116.40, 1.0),
    ("天津", 39.10, 117.20, 0.85),
    ("石家庄", 38.05, 114.50, 0.70),
    ("唐山", 39.63, 118.18, 0.55),
    ("保定", 38.87, 115.47, 0.45),
]


def grid_lat_lon():
    """生成带轻微曲率的 curvilinear 网格，模拟 Lambert 投影。"""
    lat = [0.0] * (NY * NX)
    lon = [0.0] * (NY * NX)
    for j in range(NY):
        v = j / (NY - 1)
        for i in range(NX):
            u = i / (NX - 1)
            lat[j * NX + i] = 34.9 + 8.4 * v + 0.9 * u * v - 0.55 * u * u
            lon[j * NX + i] = 112.0 + 9.2 * u - 1.3 * v * v + 0.55 * math.sin(math.pi * v)
    return lat, lon


def city_distances(lat, lon):
    """每个格点到各城市的归一化距离平方，用于城市热岛。"""
    d2 = [[0.0] * len(CITIES) for _ in range(NY * NX)]
    for idx in range(NY * NX):
        la, lo = lat[idx], lon[idx]
        for c, (_, cla, clo, _) in enumerate(CITIES):
            d2[idx][c] = ((la - cla) / 0.45) ** 2 + ((lo - clo) / 0.60) ** 2
    return d2


def terrain(u, v):
    """燕山（北）、太行山（西）、华北平原（东南）。"""
    yan = 1250.0 * math.exp(-((v - 0.88) / 0.17) ** 2) * (0.35 + 0.65 * u)
    tai = 980.0 * math.exp(-((u - 0.08) / 0.13) ** 2) * (0.30 + 0.70 * v)
    base = 25.0 + 55.0 * v
    ridge = 90.0 * math.sin(9 * u + 2) * math.sin(7 * v + 1) * max(0.0, v - 0.35)
    return max(5.0, base + yan + tai + ridge)


def rain_system(u, v, t):
    """自西向东移动的锋面降水系统，返回 0~1 强度。"""
    cu = 0.22 + 0.062 * t
    cv = 0.58 - 0.012 * t
    main = math.exp(-((u - cu) / 0.13) ** 2 - ((v - cv) / 0.22) ** 2)
    trail = 0.55 * math.exp(-((u - cu + 0.22) / 0.12) ** 2 - ((v - cv + 0.14) / 0.14) ** 2)
    cells = 0.18 * max(0.0, math.sin(14 * u - 9 * v + 1.3 * t)) ** 3
    return min(1.0, main + trail + cells)


def synth_fields():
    """生成所有气象场，返回字典：字段名 -> 扁平数组。"""
    lat, lon = grid_lat_lon()
    d2 = city_distances(lat, lon)
    hgt = [terrain((i % NX) / (NX - 1), (i // NX) / (NY - 1)) for i in range(NY * NX)]
    rain_cum = [0.0] * (NY * NX)

    fields = {
        "XLAT": lat, "XLONG": lon, "HGT": hgt,
        "T2": [], "TSK": [], "RAINNC": [], "PSFC": [], "U10": [], "V10": [],
        "RH2": [], "PBLH": [], "SNOWH": [], "LANDMASK": [],
        "T": [], "RH": [], "QVAPOR": [], "W": [], "Z": [], "U": [], "V": [],
    }

    for t in range(NT):
        hour = HOURS[t]
        sun = max(0.0, math.sin(math.pi * (hour - 6) / 14))  # 06-20 时日照
        cu = 0.22 + 0.062 * t
        cv = 0.58 - 0.012 * t
        # 三维质量点场按层暂存，最后按 (k, j, i) 顺序写入，符合 NetCDF 维度约定
        buf3d = {n: [[] for _ in range(NZ)] for n in ("T", "RH", "QVAPOR", "W", "Z")}

        for j in range(NY):
            v = j / (NY - 1)
            for i in range(NX):
                u = i / (NX - 1)
                idx = j * NX + i
                la, lo = lat[idx], lon[idx]
                h = hgt[idx]
                heat = sum(strength * math.exp(-d2[idx][c] / 0.02)
                           for c, (_, _, _, strength) in enumerate(CITIES))
                rn = rain_system(u, v, t)
                rain_cum[idx] += rn * 4.5 + 0.35 * max(0.0, math.sin(2 * math.pi * t / NT))

                # 地面温度场
                t2 = (282.5 + 5.2 * (0.55 - v) - 0.0062 * h
                      + 3.6 * sun - 2.0 * (1 - sun) + 3.2 * heat
                      - 3.0 * rn + 2.2 * math.sin(4 * u + 3 * v - 0.6 * t))
                tsk = t2 + 6.0 * sun + 1.8 * heat - 1.2 * rn

                # 气压与风场（低压环流 + 背景西风）
                du, dv = (u - cu) * 1.0, (v - cv) * 0.75
                r = math.sqrt(du * du + dv * dv) + 1e-4
                vtan = 15.0 * r / (0.08 + r) * math.exp(-r / 0.55)
                psfc = (101600.0 - 1750.0 * math.exp(-(r / 0.24) ** 2)
                        - 0.105 * h + 180.0 * math.sin(5 * u - 2 * v + 0.5 * t))
                u10 = -vtan * dv / r + 3.5 + 1.8 * math.sin(6 * v + 0.4 * t) + 0.9 * heat
                v10 = vtan * du / r - 1.5 + 1.4 * math.cos(5 * u - 0.3 * t)

                rh2 = max(4.0, min(100.0, 54.0 + 40.0 * rn + 12.0 * math.sin(3 * u + 5 * v)
                                   - 7.0 * heat + 10.0 * (1 - sun)))
                pblh = 420.0 + 1400.0 * sun + 55.0 * math.hypot(u10, v10) - 180.0 * heat
                snowh = max(0.0, 0.06 * (h - 600.0) / 900.0) if v > 0.72 else 0.0

                fields["T2"].append(t2)
                fields["TSK"].append(tsk)
                fields["RAINNC"].append(rain_cum[idx])
                fields["PSFC"].append(psfc)
                fields["U10"].append(u10)
                fields["V10"].append(v10)
                fields["RH2"].append(rh2)
                fields["PBLH"].append(max(120.0, pblh))
                fields["SNOWH"].append(snowh)
                fields["LANDMASK"].append(1.0)

                # 三维场
                for k in range(NZ):
                    p = psfc * math.exp(-0.145 * k)
                    tc = t2 - 6.3 * k + 0.45 * k * k + 2.0 * math.sin(3 * u + 2 * v) * math.exp(-k / 3)
                    rh = max(1.0, min(100.0, rh2 + 7.0 * k - 1.1 * k * k
                                      + 14.0 * rn * math.exp(-k / 2.5)))
                    tc_c = tc - 273.15                                   # 摄氏度
                    es = 6.112 * math.exp(17.67 * tc_c / (tc_c + 243.5))  # hPa
                    qv = max(0.0, 0.622 * es / max(1.0, p / 100.0 - es) * rh / 100.0)
                    w = (0.42 * rn * math.sin(math.pi * k / NZ) - 0.02
                         + 0.06 * math.sin(11 * u - 7 * v + 0.8 * t + k))
                    z = h + 780.0 * k + 45.0 * math.sin(4 * u + 3 * v) * k
                    buf3d["T"][k].append(tc)
                    buf3d["RH"][k].append(rh)
                    buf3d["QVAPOR"][k].append(qv)
                    buf3d["W"][k].append(w)
                    buf3d["Z"][k].append(z)

        # 按 (k, j, i) 顺序展平三维场
        for k in range(NZ):
            for n in ("T", "RH", "QVAPOR", "W", "Z"):
                fields[n].extend(buf3d[n][k])

        # U / V 交错网格（U: x 方向多一列；V: y 方向多一行）
        for k in range(NZ):
            for j in range(NY):
                for i in range(NX + 1):
                    u = min(1.0, i / (NX - 1))
                    v = j / (NY - 1)
                    du, dv = (u - cu), (v - cv) * 0.75
                    r = math.sqrt(du * du + dv * dv) + 1e-4
                    vtan = 15.0 * r / (0.08 + r) * math.exp(-r / 0.55)
                    base = fields["U10"][j * NX + min(i, NX - 1)]
                    fields["U"].append(-vtan * dv / r * (1 + 0.32 * k)
                                       + base + 1.6 * math.sin(5 * v + k * 0.5))
            for j in range(NY + 1):
                for i in range(NX):
                    u = i / (NX - 1)
                    v = min(1.0, j / (NY - 1))
                    du, dv = (u - cu), (v - cv) * 0.75
                    r = math.sqrt(du * du + dv * dv) + 1e-4
                    vtan = 15.0 * r / (0.08 + r) * math.exp(-r / 0.55)
                    base = fields["V10"][min(j, NY - 1) * NX + i]
                    fields["V"].append(vtan * du / r * (1 + 0.32 * k)
                                       + base + 1.2 * math.cos(4 * u + k * 0.4))

    return lat, lon, fields


def build_file(path):
    lat, lon, f = synth_fields()

    w = NetCDFWriter()
    # 维度（Time 为固定维度，便于浏览器解析）
    for name, size in [
        ("Time", NT), ("DateStrLen", 19),
        ("south_north", NY), ("west_east", NX),
        ("south_north_stag", NY + 1), ("west_east_stag", NX + 1),
        ("bottom_top", NZ), ("bottom_top_stag", NZ + 1),
    ]:
        w.dim(name, size)

    # WRF 全局属性
    for k, v in [
        ("TITLE", "WRFV4.5 OUTPUT - Jing-Jin-Ji Test Domain"),
        ("START_DATE", "2026-11-21_00:00:00"),
        ("SIMULATION_START_DATE", "2026-11-21_00:00:00"),
        ("WRF_SYSTEM", "WRF"),
        ("MAP_PROJ", 1),
        ("CEN_LAT", 39.0), ("CEN_LON", 116.5),
        ("TRUELAT1", 30.0), ("TRUELAT2", 60.0),
        ("STAND_LON", 105.0),
        ("DX", DX), ("DY", DY),
        ("NUM_LAND_CAT", 21),
    ]:
        w.gatt(k, v)

    def attrs(unit, desc, coords, stagger=""):
        return [
            ("units", NC_CHAR, unit),
            ("description", NC_CHAR, desc),
            ("coordinates", NC_CHAR, coords),
            ("stagger", NC_CHAR, stagger),
        ]

    # Times（字符数组）
    times = []
    for h in HOURS:
        s = "2026-11-21_%02d:00:00" % h
        times.extend(s.ljust(19, "\x00")[:19])
    w.var("Times", NC_CHAR, ["Time", "DateStrLen"], [], times)

    # 坐标变量
    def coord_at(dims, stagger_x=False, stagger_y=False):
        ny = NY + 1 if stagger_y else NY
        nx = NX + 1 if stagger_x else NX
        la, lo = [], []
        for j in range(ny):
            v = min(1.0, j / (NY - 1))
            for i in range(nx):
                u = min(1.0, i / (NX - 1))
                la.append(34.9 + 8.4 * v + 0.9 * u * v - 0.55 * u * u)
                lo.append(112.0 + 9.2 * u - 1.3 * v * v + 0.55 * math.sin(math.pi * v))
        return la, lo

    la, lo = coord_at(None)
    w.var("XLAT", NC_FLOAT, ["south_north", "west_east"],
          [("units", NC_CHAR, "degrees_north"), ("description", NC_CHAR, "latitude")], la)
    w.var("XLONG", NC_FLOAT, ["south_north", "west_east"],
          [("units", NC_CHAR, "degrees_east"), ("description", NC_CHAR, "longitude")], lo)
    la_u, lo_u = coord_at(None, stagger_x=True)
    w.var("XLAT_U", NC_FLOAT, ["south_north", "west_east_stag"], [], la_u)
    w.var("XLONG_U", NC_FLOAT, ["south_north", "west_east_stag"], [], lo_u)
    la_v, lo_v = coord_at(None, stagger_y=True)
    w.var("XLAT_V", NC_FLOAT, ["south_north_stag", "west_east"], [], la_v)
    w.var("XLONG_V", NC_FLOAT, ["south_north_stag", "west_east"], [], lo_v)

    # 二维变量
    def add2d(name, unit, desc, data):
        w.var(name, NC_FLOAT, ["Time", "south_north", "west_east"],
              attrs(unit, desc, "XLAT XLONG"), data)

    add2d("T2", "K", "2 m temperature", f["T2"])
    add2d("TSK", "K", "surface skin temperature", f["TSK"])
    add2d("RAINNC", "mm", "accumulated total precipitation", f["RAINNC"])
    add2d("PSFC", "Pa", "surface pressure", f["PSFC"])
    add2d("U10", "m s-1", "10 m U wind", f["U10"])
    add2d("V10", "m s-1", "10 m V wind", f["V10"])
    add2d("RH2", "%", "2 m relative humidity", f["RH2"])
    add2d("PBLH", "m", "boundary layer height", f["PBLH"])
    add2d("SNOWH", "m", "snow depth", f["SNOWH"])
    add2d("LANDMASK", "-", "land-water mask", f["LANDMASK"])

    # 静态地形
    w.var("HGT", NC_FLOAT, ["south_north", "west_east"],
          attrs("m", "terrain height", "XLAT XLONG"), f["HGT"])

    # 三维质量点变量
    def add3d(name, unit, desc, data):
        w.var(name, NC_FLOAT, ["Time", "bottom_top", "south_north", "west_east"],
              attrs(unit, desc, "XLAT XLONG", "Z"), data)

    add3d("T", "K", "temperature", f["T"])
    add3d("RH", "%", "relative humidity", f["RH"])
    add3d("QVAPOR", "kg kg-1", "water vapor mixing ratio", f["QVAPOR"])
    add3d("W", "m s-1", "vertical velocity", f["W"])
    add3d("Z", "m", "geopotential height", f["Z"])

    # 三维交错变量（C 网格）
    w.var("U", NC_FLOAT, ["Time", "bottom_top", "south_north", "west_east_stag"],
          attrs("m s-1", "x-wind component", "XLAT_U XLONG_U", "X"), f["U"])
    w.var("V", NC_FLOAT, ["Time", "bottom_top", "south_north_stag", "west_east"],
          attrs("m s-1", "y-wind component", "XLAT_V XLONG_V", "Y"), f["V"])

    size = w.write(path)
    return size, len(f["T2"]), NT


if __name__ == "__main__":
    default = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "data",
                                            "wrfout_d01_2026-11-21_00-00-00.nc"))
    out = sys.argv[1] if len(sys.argv) > 1 else default
    os.makedirs(os.path.dirname(out), exist_ok=True)
    size, n2d, nt = build_file(out)
    print("已生成: %s" % out)
    print("大小: %.2f MB | 网格: %d×%d | 层数: %d | 时间步: %d"
          % (size / 1048576.0, NX, NY, NZ, nt))
