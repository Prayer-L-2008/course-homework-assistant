#!/usr/bin/env node
/**
 * 用 packflow 的原生安装器 stub 封装 release/win-unpacked：
 *   stub + appdir zip + 8 字节小端 stub 长度 → 单个 setup.exe
 * 不依赖 electron-builder 的 NSIS 目标，也不依赖系统 TEMP 目录。
 */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const configPath = path.join(root, 'packaging', 'pack.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const unpacked = path.join(root, 'release', 'win-unpacked');
const appId = config.app_id;
const appDir = path.join(root, config.work_dir, 'appdir', appId);
const exePath = path.join(unpacked, `${appId}.exe`);

if (!fs.existsSync(exePath)) {
  console.error(`找不到 ${exePath}，请先执行 npm run dist:dir 生成 release/win-unpacked。`);
  process.exit(1);
}

console.log(`[installer] 暂存 win-unpacked → ${path.relative(root, appDir)}`);
fs.rmSync(appDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });
fs.cpSync(unpacked, appDir, { recursive: true, force: true });

if (!fs.existsSync(path.join(appDir, `${appId}.exe`))) {
  console.error('暂存后的 win-unpacked 中缺少主程序 exe。');
  process.exit(1);
}

const packed = spawnSync(
  process.env.PYTHON || 'python',
  [path.join(root, 'packaging', 'packflow', 'pack.py'), '--config', configPath, '--skip-exe'],
  { cwd: root, stdio: 'inherit', env: process.env },
);
if (packed.error) {
  console.error('[installer] 无法启动 packflow：', packed.error.message);
  process.exit(1);
}
if (packed.status !== 0) {
  console.error(`[installer] packflow 退出码 ${packed.status}`);
  process.exit(packed.status || 1);
}

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const setupPath = path.join(root, 'release', config.installer_name.replace('{version}', version));
if (!fs.existsSync(setupPath)) {
  console.error(`[installer] 未找到预期安装包：${setupPath}`);
  process.exit(1);
}
const size = fs.statSync(setupPath).size;
console.log(`[installer] 完成：${setupPath}（${(size / 1048576).toFixed(1)} MB）`);
