// Cline Pass 上游控制台 看护进程（零依赖，Node >= 18）
//
// 用途：把 server.js 交给一个活得比它久的父进程看护，子进程异常退出就重新拉起。
//   node supervise.mjs node server.js
// （start_cline_pass_switcher.bat 已经默认用它启动。）
//
// 为什么必须由外部进程做：进程一旦结束，它自己的代码、定时器、监听器全部消失，
// 没有任何"尸体里的代码"能重新启动它——自愈只能靠外部看护者。
//
// 重启策略：
// - 退出码 0（正常停止）→ 不重启，看护进程一并结束
// - 子进程被 Ctrl+C 终止 → 不重启（否则用户按 Ctrl+C 会被理解成"重启服务"）
// - 启动后很快就失败 → 判为启动失败（端口占用/配置错误），退避重启 1s→2s→4s…（上限 30s）
// - 连续 MAX_FAST_FAILURES 次快速失败 → 放弃并明确报错，避免疯狂拉起进程刷屏
// - 稳定运行超过 STABLE_RUN_MS 后再崩 → 属偶发崩溃：重置计数、按基础延迟重启（可持续自愈）
import { spawn } from 'node:child_process';

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) {
  console.error('用法: node supervise.mjs <命令> [参数...]   例如: node supervise.mjs node server.js');
  process.exit(2);
}

const MAX_FAST_FAILURES = Number(process.env.MAX_FAST_FAILURES || 5);
const BASE_DELAY_MS = Number(process.env.RESTART_DELAY_MS || 1000);
const MAX_DELAY_MS = Number(process.env.MAX_RESTART_DELAY_MS || 30000);
const STABLE_RUN_MS = Number(process.env.STABLE_RUN_MS || 60000);
const CTRL_C_EXIT = 3221225786;        // Windows: STATUS_CONTROL_C_EXIT (0xC000013A)
const CTRL_C_EXIT_SIGNED = -1073741510;
const CTRL_C_EXIT_TRUNCATED = 58;      // 若被截断成 8 位，则是 0x3A

const ts = () => new Date().toTimeString().slice(0, 8);
const log = (m) => console.log(`[看护 ${ts()}] ${m}`);
const err = (m) => console.error(`[看护 ${ts()}] ${m}`);

let stopping = false;
let child = null;
let fastFailures = 0;

function stop(reason) {
  if (stopping) return;
  stopping = true;
  log(`收到 ${reason}，停止看护并结束子进程`);
  try { child?.kill(); } catch { /* 可能已经退出 */ }
  setTimeout(() => process.exit(0), 300);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) {
  try { process.on(sig, () => stop(sig)); } catch { /* 该平台不支持这个信号 */ }
}

function launch() {
  const startedAt = Date.now();
  log(`启动: ${cmd} ${args.join(' ')}`);
  child = spawn(cmd, args, { stdio: 'inherit', env: process.env });
  child.on('error', (e) => { err(`无法启动子进程: ${e.message}`); process.exit(1); });
  child.on('exit', (code) => {
    const lived = Date.now() - startedAt;
    if (stopping) { log(`子进程已结束（退出码 ${code}），看护退出`); process.exit(0); }
    if (code === 0) { log('子进程正常退出，看护一并结束'); process.exit(0); }
    if (code === CTRL_C_EXIT || code === CTRL_C_EXIT_SIGNED || code === CTRL_C_EXIT_TRUNCATED) {
      log('子进程被 Ctrl+C 终止，不重启');
      process.exit(0);
    }
    if (lived < STABLE_RUN_MS) fastFailures += 1; else fastFailures = 0;
    if (fastFailures >= MAX_FAST_FAILURES) {
      err(`连续 ${fastFailures} 次启动后很快失败（最后一次存活 ${Math.round(lived / 1000)}s），停止重启`);
      err('请检查上面的报错，常见原因是端口被占用或配置有误。');
      process.exit(1);
    }
    const wait = fastFailures <= 1 ? BASE_DELAY_MS : Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (fastFailures - 1));
    err(`子进程异常退出（退出码 ${code}，存活 ${Math.round(lived / 1000)}s），${wait}ms 后重启（第 ${fastFailures} 次连续异常）`);
    setTimeout(launch, wait);
  });
}

log(`看护启动: ${cmd} ${args.join(' ')}`);
log(`策略: 快速失败上限 ${MAX_FAST_FAILURES} 次 · 退避 ${BASE_DELAY_MS}ms→${MAX_DELAY_MS}ms · 稳定运行 ${Math.round(STABLE_RUN_MS / 1000)}s 后重置计数`);
launch();
