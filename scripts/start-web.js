"use strict";

// One-click launcher for the local web workbench: starts the Express server,
// opens the default browser, and keeps running until Ctrl+C.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { spawn } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const argv = process.argv.slice(2);
function readArg(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}
const noOpen = argv.includes("--no-open") || process.env.JNU_NO_OPEN === "1";
const requestedPort = Number(readArg("--port") || process.env.PORT || 3210);
const startPort = Number.isInteger(requestedPort) && requestedPort > 0 && requestedPort < 65536 ? requestedPort : 3210;
const appDataDir = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
const familyDir = path.join(appDataDir, "JNU-course");
if (!process.env.JNU_RUNTIME_DIR) {
  process.env.JNU_RUNTIME_DIR = path.join(familyDir, "grab", "runtime");
}
const runtimeDir = process.env.JNU_RUNTIME_DIR;
const exchangeDir = path.join(familyDir, "exchange");
const pidFile = path.join(runtimeDir, "web-launcher.json");

function ensureRuntimeDirs() {
  fs.mkdirSync(runtimeDir, { recursive: true });
  fs.mkdirSync(exchangeDir, { recursive: true });
}

function reportError(message) {
  console.error(message);
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.appendFileSync(path.join(runtimeDir, "web-launcher-error.log"), new Date().toISOString() + " " + message + "\n", "utf8");
  } catch (error) {
    // Nothing else we can do without a window.
  }
}

function writePidFile(port, url) {
  try {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(pidFile, JSON.stringify({ pid: process.pid, port, url, runtimeDir, startedAt: new Date().toISOString() }, null, 2), "utf8");
  } catch (error) {
    // Launcher still works when the pid file cannot be written.
  }
}

function removePidFile() {
  try {
    const info = JSON.parse(fs.readFileSync(pidFile, "utf8"));
    if (Number(info.pid) === process.pid) fs.unlinkSync(pidFile);
  } catch (error) {
    // Already gone or not ours.
  }
}

async function stopRunning() {
  let info;
  try {
    info = JSON.parse(fs.readFileSync(pidFile, "utf8"));
  } catch (error) {
    console.log("没有找到正在运行的网页版启动器记录。");
    return;
  }
  const pid = Number(info && info.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    try { fs.unlinkSync(pidFile); } catch (error) {}
    console.log("启动器记录无效，已清理。");
    return;
  }
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch (error) {
    alive = !!(error && error.code === "EPERM");
  }
  if (alive) {
    try {
      process.kill(pid);
    } catch (error) {
      console.error("停止失败: " + (error && error.message || error));
      process.exitCode = 1;
      return;
    }
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      try {
        process.kill(pid, 0);
      } catch (error) {
        alive = false;
        break;
      }
    }
  }
  try { fs.unlinkSync(pidFile); } catch (error) {}
  if (alive) {
    console.log("已请求停止，但进程仍在退出中。");
    process.exitCode = 1;
  } else {
    console.log("暨大选课工作台（网页开发模式）已停止。");
  }
}

function openBrowser(url) {
  try {
    if (process.platform === "win32") {
      spawn("cmd", ["/d", "/c", "start", "", url], { stdio: "ignore", detached: true, windowsHide: true }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { stdio: "ignore", detached: true }).unref();
    } else {
      spawn("xdg-open", [url], { stdio: "ignore", detached: true }).unref();
    }
  } catch (error) {
    console.error("无法自动打开浏览器，请手动访问: " + url);
  }
}

function probe(url, timeoutMs) {
  return new Promise((resolve) => {
    const request = http.get(url + "/api/state", { timeout: timeoutMs }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { if (body.length < 65536) body += chunk; });
      response.on("end", () => {
        try {
          const data = JSON.parse(body);
          resolve(!!(data && data.settings && Array.isArray(data.courses)));
        } catch (error) {
          resolve(false);
        }
      });
    });
    request.on("timeout", () => { request.destroy(); resolve(false); });
    request.on("error", () => resolve(false));
  });
}

async function main() {
  ensureRuntimeDirs();
  if (argv.includes("--stop")) {
    await stopRunning();
    return;
  }
  if (!fs.existsSync(path.join(ROOT, "node_modules", "express")) || !fs.existsSync(path.join(ROOT, "node_modules", "playwright-core"))) {
    reportError("[启动失败] 缺少运行依赖（需要 npm install 安装 express 与 playwright-core）。请在项目目录执行: npm install");
    process.exitCode = 1;
    return;
  }
  const preferredUrl = "http://127.0.0.1:" + startPort;
  if (await probe(preferredUrl, 600)) {
    console.log("暨大选课工作台（网页开发模式）已在运行: " + preferredUrl);
    if (!noOpen) openBrowser(preferredUrl);
    return;
  }
  const { startServer, shutdown } = require(path.join(ROOT, "src", "server.js"));
  let handle = null;
  let lastError = null;
  for (let offset = 0; offset < 20 && !handle; offset++) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    try {
      handle = await startServer(candidate);
    } catch (error) {
      lastError = error;
      if (error && error.code === "EADDRINUSE") continue;
      throw error;
    }
  }
  if (!handle) throw lastError || new Error("找不到可用的本地端口");
  const url = "http://127.0.0.1:" + handle.port;
  console.log("");
  console.log("============================================================");
  console.log(" 暨大选课工作台 · 网页开发模式已启动（仅监听本机）");
  console.log(" 打开地址: " + url);
  console.log(" 数据目录: " + runtimeDir + "（个人档案/任务/浏览器数据只保存在本机）");
  console.log(" 共享交换目录: " + exchangeDir);
  console.log(" 默认演练模式；在页面里新建档案后即可使用。");
  console.log(" 关闭本窗口或按 Ctrl+C 停止服务；无窗口模式可运行 stop-web.vbs 停止。");
  console.log("============================================================");
  writePidFile(handle.port, url);
  process.on("exit", removePidFile);
  if (!noOpen) openBrowser(url);

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try { await shutdown(); } catch (error) { console.error(error && error.message || error); }
    removePidFile();
    process.exit(0);
  }
  process.on("SIGINT", () => { stop(); });
  process.on("SIGTERM", () => { stop(); });
  process.on("SIGHUP", () => { stop(); });
}

main().catch((error) => {
  reportError("[启动失败] " + (error && error.message || error));
  if (error && error.code === "EADDRINUSE") reportError("端口被占用，请关闭占用程序或指定其他端口: node scripts\\start-web.js --port 3211");
  process.exitCode = 1;
});
