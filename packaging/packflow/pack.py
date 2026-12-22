# -*- coding: utf-8 -*-
"""packflow —— Windows Python 桌面应用通用打包工作流（可复制到其他工作区使用）。

流程
    1. MinGW 编译原生卸载器 uninstall.exe 与安装器 stub setup_stub.exe
       （资源/版本/名称/快捷方式名等全部来自配置生成的 pack_config.h 与 app.rc）
    2. PyInstaller --onedir 打包桌面版 exe（使用项目 spec，或按配置自动生成最小 spec）
    3. uninstall.exe 放进 appdir
    4. appdir 打 zip → 追加到 stub 尾部 + 8 字节小端 stub 长度 → 单文件安装包
    5. 源码打 zip（默认排除缓存/敏感文件，可附带安装器源码等额外文件）

用法
    python pack.py --config pack.json              # 全流程
    python pack.py --config pack.json --skip-exe   # 复用已有 appdir，只重打安装包/源码包
    python pack.py --config pack.json --keep       # 保留 PyInstaller 中间目录

配置字段与示例见同目录 README.md 与 example.pack.json。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
TEMPLATES = os.path.join(HERE, "templates")
STAMP = time.time()

DEFAULT_SKIP_DIRS = {"__pycache__", ".idea", ".pytest_cache", ".git", "node_modules", ".venv", "venv"}
DEFAULT_SKIP_FILES = {".env", "cookies.json", "settings.json"}
DEFAULT_SKIP_EXT = (".pyc", ".log", ".key", ".pem", ".zip", ".exe")

MINGW_CANDIDATES = [
    os.environ.get("PACK_MINGW", ""),
    os.environ.get("HNU_MINGW", ""),
    r"C:\Program Files (x86)\Dev-Cpp\MinGW32\bin",
    r"C:\Program Files\Dev-Cpp\MinGW32\bin",
    r"C:\Dev-Cpp\MinGW32\bin",
    r"C:\msys64\mingw64\bin",
    r"C:\msys64\ucrt64\bin",
    r"C:\Program Files\Git\mingw64\bin",
]


def log(msg: str) -> None:
    print(f"[{time.time() - STAMP:6.1f}s] {msg}", flush=True)


def c_wstr(s: str) -> str:
    """把 Python 字符串转成 C++ 宽字符串字面量。"""
    return 'L"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def rc_escape(s: str) -> str:
    return s.replace('"', '""')


class Packer:
    def __init__(self, config_path: str) -> None:
        self.config_path = os.path.abspath(config_path)
        if not os.path.isfile(self.config_path):
            raise SystemExit(f"找不到配置文件：{self.config_path}")
        self.conf_dir = os.path.dirname(self.config_path)
        with open(self.config_path, encoding="utf-8-sig") as f:
            self.cfg = json.load(f)

        root = self.cfg.get("root", ".")
        self.root = os.path.normpath(os.path.join(self.conf_dir, root))

        self.app_id = self.cfg["app_id"]
        self.display_name = self.cfg.get("display_name", self.app_id)
        self.product_name = self.cfg.get("product_name", self.display_name)
        self.publisher = self.cfg.get("publisher", self.app_id)
        self.description = self.cfg.get("description", f"{self.app_id} Setup")

        self.src = self.P(self.cfg.get("source_dir", "src"))
        self.dist = self.P(self.cfg.get("dist_dir", "dist"))
        self.work = self.P(self.cfg.get("work_dir", "build_work"))
        self.appdir = os.path.join(self.work, "appdir")
        self.dirwork = os.path.join(self.work, "dirwork")
        self.pyi = self.P(self.cfg["pyinstaller_dir"]) if self.cfg.get("pyinstaller_dir") else None
        self.icon = self.P(self.cfg["icon"]) if self.cfg.get("icon") else None
        self.manifest = self.P(self.cfg["manifest"]) if self.cfg.get("manifest") else None
        self.spec = self.P(self.cfg["spec"]) if self.cfg.get("spec") else None
        self.entry = self.cfg.get("entry", "app_entry.py")

        self.install_subdir = self.cfg.get("install_subdir", self.app_id)
        self.shortcut_name = self.cfg.get("shortcut_name", self.display_name)
        self.data_hint = self.cfg.get("data_hint", "%LOCALAPPDATA%\\" + self.app_id.lower())
        low = self.app_id.lower()
        self.payload_zip_name = self.cfg.get("payload_zip_name", f"{low}_payload.zip")
        self.uninstall_tmp_name = self.cfg.get("uninstall_tmp_name", f"{low}_uninstall_tmp.exe")
        self.installer_name = self.cfg.get("installer_name", "{app_id}_v{version}_setup.exe")
        self.source_zip_name = self.cfg.get("source_zip_name", "{app_id}_v{version}_源代码.zip")

    # ---------- 路径与基础工具 ----------
    def P(self, value: str) -> str:
        return os.path.normpath(value if os.path.isabs(value) else os.path.join(self.root, value))

    def version(self) -> str:
        vf = self.cfg.get("version_file")
        if not vf:
            raise SystemExit("配置缺少 version_file（版本号来源文件）")
        path = self.P(vf)
        with open(path, encoding="utf-8-sig") as f:
            text = f.read()
        regex = self.cfg.get("version_regex", r"__version__\s*=\s*['\"]([^'\"]+)['\"]")
        m = re.search(regex, text)
        if not m:
            raise SystemExit(f"读不到版本号：{path}（regex={regex}）")
        return m.group(1)

    @staticmethod
    def run(cmd: list[str], cwd: str, env: dict | None = None, quiet: bool = False) -> None:
        log("$ " + " ".join(cmd))
        p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True,
                           text=True, errors="replace")
        if p.returncode != 0:
            sys.stderr.write((p.stdout or "")[-4000:] + "\n" + (p.stderr or "")[-4000:] + "\n")
            raise SystemExit(f"命令失败（exit {p.returncode}）：{cmd[0]}")
        if not quiet and (p.stdout or "").strip():
            log((p.stdout or "").strip()[-800:])

    def mingw_bin(self) -> str:
        for cand in MINGW_CANDIDATES:
            if cand and os.path.isfile(os.path.join(cand, "g++.exe")):
                return cand
        exe = shutil.which("g++")
        if exe:
            return os.path.dirname(exe)
        raise SystemExit("找不到 MinGW（g++）。设置环境变量 PACK_MINGW 指向 MinGW 的 bin 目录。")

    # ---------- 生成原生安装器的配置头与资源脚本 ----------
    def write_header(self) -> None:
        macros = {
            "APP_ID": self.app_id,
            "APP_DISPLAY_NAME": self.display_name,
            "APP_INSTALL_SUBDIR": self.install_subdir,
            "APP_SHORTCUT_BASENAME": self.shortcut_name,
            "APP_EXE_NAME": f"{self.app_id}.exe",
            "APP_UNINSTALL_EXE": "uninstall.exe",
            "APP_PAYLOAD_ZIP": self.payload_zip_name,
            "APP_UNINSTALL_TMP": self.uninstall_tmp_name,
            "APP_DATA_HINT": self.data_hint,
            "APP_WINDOW_CLASS": f"{self.app_id}InstallWnd",
        }
        lines = ["#pragma once", "// 由 packflow/pack.py 根据 pack.json 自动生成，请勿手改"]
        for k, v in macros.items():
            lines.append(f"#define {k} {c_wstr(v)}")
        with open(os.path.join(self.work, "pack_config.h"), "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines) + "\n")

    @staticmethod
    def ver_nums(ver: str) -> str:
        parts = [int(x) for x in re.findall(r"\d+", ver)][:4]
        while len(parts) < 4:
            parts.append(0)
        return ",".join(str(x) for x in parts)

    def write_rc(self, ver: str) -> None:
        work = self.work
        icon_line = ""
        if self.icon:
            if not os.path.isfile(self.icon):
                raise SystemExit(f"找不到图标：{self.icon}")
            shutil.copy2(self.icon, os.path.join(work, "app.ico"))
            icon_line = '101 ICON "app.ico"\n'
        manifest_src = self.manifest if (self.manifest and os.path.isfile(self.manifest)) \
            else os.path.join(TEMPLATES, "app.manifest")
        shutil.copy2(manifest_src, os.path.join(work, "app.manifest"))

        num = self.ver_nums(ver)
        rc = (
            '1 24 "app.manifest"\n'
            + icon_line
            + "1 VERSIONINFO\n"
            f"FILEVERSION {num}\n"
            f"PRODUCTVERSION {num}\n"
            "FILEOS 0x4\n"
            "FILETYPE 0x1\n"
            "BEGIN\n"
            '  BLOCK "StringFileInfo"\n'
            "  BEGIN\n"
            '    BLOCK "040904b0"\n'
            "    BEGIN\n"
            f'      VALUE "CompanyName", "{rc_escape(self.publisher)}"\n'
            f'      VALUE "FileDescription", "{rc_escape(self.description)}"\n'
            f'      VALUE "FileVersion", "{rc_escape(ver)}"\n'
            f'      VALUE "InternalName", "{rc_escape(self.app_id)}"\n'
            f'      VALUE "OriginalFilename", "{rc_escape(self.app_id)}_setup.exe"\n'
            f'      VALUE "ProductName", "{rc_escape(self.product_name)}"\n'
            f'      VALUE "ProductVersion", "{rc_escape(ver)}"\n'
            "    END\n"
            "  END\n"
            '  BLOCK "VarFileInfo"\n'
            "  BEGIN\n"
            '    VALUE "Translation", 0x409, 1200\n'
            "  END\n"
            "END\n"
        )
        with open(os.path.join(work, "app.rc"), "w", encoding="utf-8", newline="\n") as f:
            f.write(rc)

    def build_native(self, ver: str) -> tuple[str, str]:
        """编译安装器 stub 与卸载器，返回 (stub, uninstall.exe)。"""
        os.makedirs(self.work, exist_ok=True)
        self.write_header()
        self.write_rc(ver)

        stub = os.path.join(self.work, "setup_stub.exe")
        unin = os.path.join(self.work, "uninstall.exe")
        bin_dir = self.mingw_bin()
        env = dict(os.environ)
        env["PATH"] = bin_dir + os.pathsep + env.get("PATH", "")
        gpp = os.path.join(bin_dir, "g++.exe")
        windres = os.path.join(bin_dir, "windres.exe")
        obj = os.path.join(self.work, "app_res.o")

        # 资源里没有 #include；Windows 上没有 cat，用 `cmd /c type` 当预处理器即可。
        # 注意：不能给 windres 传 -I（会被原样转给 `cmd /c type`），靠 cwd 找到 app.ico / app.manifest。
        self.run([windres, "--preprocessor=cmd /c type", "app.rc", "-O", "coff", "-o", "app_res.o"],
                 cwd=self.work, env=env)
        self.run([gpp, "-O2", "-mwindows", "-static", "-I", self.work,
                  os.path.join(TEMPLATES, "native_installer.cpp"), obj, "-o", stub,
                  "-lole32", "-luuid", "-lshell32", "-lcomctl32", "-luser32",
                  "-lgdi32", "-lshlwapi"], cwd=self.work, env=env)

        # 卸载器必须嵌入 asInvoker manifest：文件名含 install，缺少 manifest 时
        # Windows 的 UAC 安装程序检测会误判并强制要求提升权限。
        with open(os.path.join(self.work, "uninstall.rc"), "w", encoding="utf-8", newline="\n") as f:
            f.write('1 24 "app.manifest"\n')
        self.run([windres, "--preprocessor=cmd /c type", "uninstall.rc", "-O", "coff", "-o", "uninstall_res.o"],
                 cwd=self.work, env=env)
        self.run([gpp, "-Os", "-s", "-mwindows", "-static", "-I", self.work,
                  os.path.join(TEMPLATES, "native_uninstall.cpp"),
                  os.path.join(self.work, "uninstall_res.o"), "-o", unin,
                  "-lole32", "-luuid", "-lshell32", "-luser32", "-lgdi32"], cwd=self.work, env=env)
        log(f"stub {os.path.getsize(stub) / 1024:.0f} KB｜uninstall {os.path.getsize(unin) / 1024:.0f} KB")
        return stub, unin

    # ---------- PyInstaller ----------
    def auto_spec_text(self) -> str:
        py = self.cfg.get("pyinstaller", {})
        extra = [self.P(x) for x in self.cfg.get("extra_pythonpath", [])]
        pathex = [self.src] + [x for x in extra if os.path.isdir(x)]
        datas = []
        for item in py.get("datas", []):
            src, dst = item[0], item[1]
            abs_src = src if os.path.isabs(src) else os.path.join(self.src, src)
            datas.append((abs_src, dst))
        entry = self.entry if os.path.isabs(self.entry) else os.path.join(self.src, self.entry)
        hidden = py.get("hiddenimports", [])
        console = bool(py.get("console", False))
        exe_args = [
            "    pyz,",
            "    a.scripts,",
            "    [],",
            "    exclude_binaries=True,",
            f"    name={self.app_id!r},",
            "    debug=False,",
            "    bootloader_ignore_signals=False,",
            "    strip=False,",
            "    upx=True,",
            f"    console={console!r},",
            "    disable_windowed_traceback=False,",
            "    argv_emulation=False,",
            "    target_arch=None,",
            "    codesign_identity=None,",
            "    entitlements_file=None,",
        ]
        if self.icon:
            exe_args.append("    icon=[ICON],")
        return (
            "# -*- mode: python ; coding: utf-8 -*-\n"
            "import os\n"
            "ICON = os.environ.get('PACK_ICON') or None\n"
            f"a = Analysis(\n    [{entry!r}],\n    pathex={pathex!r},\n    binaries=[],\n"
            f"    datas={datas!r},\n    hiddenimports={hidden!r},\n    hookspath=[],\n"
            "    hooksconfig={},\n    runtime_hooks=[],\n    excludes=[],\n"
            "    noarchive=False,\n    optimize=0,\n)\n"
            "pyz = PYZ(a.pure)\n"
            "exe = EXE(\n" + "\n".join(exe_args) + "\n)\n"
            "coll = COLLECT(\n    exe,\n    a.binaries,\n    a.datas,\n    strip=False,\n"
            f"    upx=True,\n    upx_exclude=[],\n    name={self.app_id!r},\n)\n"
        )

    def build_exe(self) -> None:
        """PyInstaller --onedir 打桌面版。"""
        if self.pyi and not os.path.isdir(self.pyi):
            raise SystemExit(f"缺少内置 PyInstaller：{self.pyi}"
                             "（可在配置中把 pyinstaller_dir 留空改用系统 PyInstaller，或拷贝 pyi/ 目录）")
        if os.path.isdir(self.appdir):
            shutil.rmtree(self.appdir, ignore_errors=True)

        env = dict(os.environ)
        path_parts = []
        if self.pyi:
            path_parts.append(self.pyi)
        for extra in self.cfg.get("extra_pythonpath", []):
            path_parts.append(self.P(extra))
        path_parts.append(self.src)
        old_pp = env.get("PYTHONPATH")
        if old_pp:
            path_parts.append(old_pp)
        env["PYTHONPATH"] = os.pathsep.join(path_parts)
        env["PYINSTALLER_CONFIG_DIR"] = os.path.join(self.work, "pyicfg")
        env["PYTHONIOENCODING"] = "utf-8"
        if self.icon:
            env["PACK_ICON"] = self.icon
            env["HNU_ICON"] = self.icon  # 兼容旧 spec

        if self.spec:
            if not os.path.isfile(self.spec):
                raise SystemExit(f"找不到 spec：{self.spec}")
            spec_path = self.spec
            env.setdefault("PACK_ICON", self.icon or "")
        else:
            os.makedirs(self.work, exist_ok=True)
            spec_path = os.path.join(self.work, f"{self.app_id}.spec")
            with open(spec_path, "w", encoding="utf-8", newline="\n") as f:
                f.write(self.auto_spec_text())

        self.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
                  "--distpath", self.appdir, "--workpath", self.dirwork, spec_path],
                 cwd=self.src, env=env)
        exe = os.path.join(self.appdir, self.app_id, f"{self.app_id}.exe")
        if not os.path.isfile(exe):
            raise SystemExit(f"PyInstaller 没有产出 {exe}")
        log(f"桌面版就绪：{exe}")

    # ---------- 组装安装包与源码包 ----------
    def zip_appdir(self, out_zip: str) -> int:
        app = os.path.join(self.appdir, self.app_id)
        n = 0
        with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for base, _dirs, files in os.walk(app):
                for f in sorted(files):
                    full = os.path.join(base, f)
                    z.write(full, os.path.relpath(full, app))
                    n += 1
        return n

    def make_installer(self, ver: str, stub: str) -> str:
        """安装包 = stub + 只读程序数据 zip + 8 字节小端 stub 长度。"""
        os.makedirs(self.dist, exist_ok=True)
        payload = os.path.join(self.work, "payload.zip")
        n = self.zip_appdir(payload)
        name = self.installer_name.format(app_id=self.app_id, version=ver)
        out = os.path.join(self.dist, name)
        with open(stub, "rb") as f:
            head = f.read()
        with open(out, "wb") as f:
            f.write(head)
            with open(payload, "rb") as p:
                shutil.copyfileobj(p, f, 1 << 20)
            f.write(len(head).to_bytes(8, "little"))
        log(f"安装包：{out}（{n} 个文件，{os.path.getsize(out) / 1048576:.1f} MB）")
        return out

    def make_source_zip(self, ver: str) -> str:
        os.makedirs(self.dist, exist_ok=True)
        sz = self.cfg.get("source_zip", {})
        skip_dirs = set(DEFAULT_SKIP_DIRS) | set(sz.get("exclude_dirs", []))
        skip_files = set(DEFAULT_SKIP_FILES) | set(sz.get("exclude_files", []))
        skip_ext = tuple(sz.get("exclude_ext", DEFAULT_SKIP_EXT))
        name = self.source_zip_name.format(app_id=self.app_id, version=ver)
        out = os.path.join(self.dist, name)
        n = 0
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for base, dirs, files in os.walk(self.src):
                dirs[:] = sorted(d for d in dirs if d not in skip_dirs)
                for f in sorted(files):
                    if f in skip_files or f.endswith(skip_ext):
                        continue
                    full = os.path.join(base, f)
                    z.write(full, os.path.relpath(full, self.src))
                    n += 1
            for item in sz.get("extra_files", []):
                if isinstance(item, str):
                    path, arc = item, os.path.basename(item)
                else:
                    path, arc = item["path"], item.get("arc", os.path.basename(item["path"]))
                full = self.P(path)
                if os.path.isfile(full):
                    z.write(full, arc)
                    n += 1
                elif item.get("optional") if isinstance(item, dict) else False:
                    continue
                else:
                    raise SystemExit(f"源码包附加文件不存在：{full}")
        log(f"源码包：{out}（{n} 个文件，{os.path.getsize(out) / 1048576:.1f} MB）")
        return out

    # ---------- 主流程 ----------
    def build(self, skip_exe: bool = False, keep: bool = False) -> None:
        os.makedirs(self.work, exist_ok=True)
        os.makedirs(self.dist, exist_ok=True)
        ver = self.version()
        log(f"版本 {ver}｜应用 {self.display_name}（{self.app_id}）｜项目根 {self.root}")

        stub, unin = self.build_native(ver)

        if not skip_exe:
            self.build_exe()
        app_exe = os.path.join(self.appdir, self.app_id, f"{self.app_id}.exe")
        if not os.path.isfile(app_exe):
            raise SystemExit(f"没有 {app_exe}，先跑一次完整打包")
        shutil.copy2(unin, os.path.join(os.path.dirname(app_exe), "uninstall.exe"))

        self.make_installer(ver, stub)
        self.make_source_zip(ver)

        if not keep and os.path.isdir(self.dirwork):
            shutil.rmtree(self.dirwork, ignore_errors=True)
        log("完成")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="packflow 通用 Windows 应用打包")
    ap.add_argument("--config", default=os.path.join(os.getcwd(), "pack.json"),
                    help="pack.json 配置路径（默认 当前目录/pack.json）")
    ap.add_argument("--skip-exe", action="store_true", help="复用已有 appdir，不跑 PyInstaller")
    ap.add_argument("--keep", action="store_true", help="保留 PyInstaller 中间目录")
    args = ap.parse_args(argv)
    Packer(args.config).build(skip_exe=args.skip_exe, keep=args.keep)
    return 0


if __name__ == "__main__":
    sys.exit(main())
