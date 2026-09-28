// 回归测试：上游在 SSE 传输中途断连时，代理进程必须存活（修复前会以 exit 1 崩溃）
//
// 用法：node test/stream-interrupt.test.mjs
// 自包含：内部起一个 mock 上游 + 一份隔离 DATA_DIR，不需要任何依赖。
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP_LOGS = process.env.KEEP_TEST_LOGS === '1';

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 模拟上游：200 + text/event-stream，写一个 chunk 后直接销毁 socket（等价对端 ECONNRESET）
function startMockUpstream(port) {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('data: {"choices":[{"delta":{"content":"he"}}]}\n\n');
      setTimeout(() => res.socket.destroy(), 300);
    });
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve(srv)));
}

async function waitReady(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch { /* 还没起来 */ }
    await sleep(100);
  }
  return false;
}

let mockSrv = null;
let proxy = null;
let dataDir = null;
let failed = false;

function fail(msg, extra = '') {
  failed = true;
  console.error(`✗ ${msg}`);
  if (extra) console.error(extra.trimEnd());
}

try {
  const mockPort = await freePort();
  const proxyPort = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-stream-test-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    port: proxyPort,
    upstreamBase: `http://127.0.0.1:${mockPort}`,
    accounts: [{ name: 'test', key: 'sk_test', enabled: true }],
    accountMode: 'single',
    activeAccount: 0,
    knownModels: ['cline-pass/test-model'],
    perModel: {},
  }, null, 2));

  mockSrv = await startMockUpstream(mockPort);

  // 日志走文件而不是管道（避免受限环境下的 stdio 管道限制）
  const outFd = fs.openSync(path.join(dataDir, 'proxy.out'), 'w');
  const errFd = fs.openSync(path.join(dataDir, 'proxy.err'), 'w');
  proxy = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATA_DIR: dataDir, BIND_HOST: '127.0.0.1' },
    stdio: ['ignore', outFd, errFd],
  });
  fs.closeSync(outFd);
  fs.closeSync(errFd);

  if (!(await waitReady(`http://127.0.0.1:${proxyPort}/api/meta`))) {
    throw new Error('代理未能在 8s 内启动');
  }

  // 发起流式请求，读一部分后上游断连
  let clientErr = null;
  try {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'cline-pass/test-model', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
    });
    for await (const _ of res.body) { /* 消费到断流 */ }
  } catch (e) {
    clientErr = e;
  }
  console.log(`· 客户端观察到的结果：${clientErr ? `流中断（${clientErr.message}）` : '流正常结束'}`);

  await sleep(2000);

  const exitCode = proxy.exitCode;
  if (exitCode === null) {
    console.log('✓ 上游 SSE 中途断连后，代理进程仍然存活');
  } else {
    const err = fs.readFileSync(path.join(dataDir, 'proxy.err'), 'utf8');
    fail(`上游 SSE 中途断连导致代理进程退出（exit ${exitCode}）`, err.split('\n').slice(0, 14).join('\n'));
  }
} catch (e) {
  fail(`测试自身异常：${e.message}`);
} finally {
  try { proxy?.kill(); } catch {}
  try { mockSrv?.close(); } catch {}
  await sleep(300);
  if (dataDir && !KEEP_LOGS && !failed) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {}
  } else if (dataDir) {
    console.log(`· 日志留在：${dataDir}`);
  }
}

process.exit(failed ? 1 : 0);
