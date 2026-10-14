// 回归测试：上游模型覆盖（perModel.upstreamModel）+ 探测渠道清单「只增不删」
//
// 用法：node test/upstream-model.test.mjs
// 自包含：内部起一个 mock 上游 + 一份隔离 DATA_DIR，无依赖、不消耗真实额度。
//
// 覆盖的行为：
//  1. 覆盖生效时，发往网关的 model 被替换，代理对外的模型名与配置键不变；
//  2. 未配置覆盖的模型原样透传（不会被误改）；
//  3. 响应头 X-Cline-Upstream-Model 与请求历史都记录了实际发出的上游模型；
//  4. /api/config 拒绝非法上游模型；字段缺失时保留原值；显式置空 = 清除覆盖；
//  5. 探测拿不到渠道清单时保留上一次结果（修复前会被清成 0）。
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEEP_LOGS = process.env.KEEP_TEST_LOGS === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const OVERRIDE = 'deepseek/deepseek-v4.1-flash';
const MODEL = 'cline-pass/demo';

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

let failures = 0;
function check(name, ok, extra = '') {
  if (ok) console.log(`✓ ${name}`);
  else { failures++; console.error(`✗ ${name}${extra ? ` —— ${extra}` : ''}`); }
}

// mock 上游：canonicalSlug 回显收到的 model，所以「代理是否真的改发了 model」可以从响应里直接读出来。
// 假上游探测请求（only:['__probe__']）在 harvestMode='list' 时报出渠道清单，='none' 时静默按普通请求处理。
function startMockUpstream(port) {
  const state = { lastModel: null, requested: [], harvestMode: 'list' };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { /* 非法 body 也照常回应，测试里不会出现 */ }
      const isProbe = body?.providerOptions?.gateway?.only?.[0] === '__probe__'
        || body?.provider?.only?.[0] === '__probe__';
      state.lastModel = body.model;
      state.requested.push(body.model);
      if (isProbe && state.harvestMode === 'list') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'no such provider. Available providers are: alpha, beta. Learn more' }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'chatcmpl-mock',
        model: body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }],
        provider_metadata: { gateway: { routing: { finalProvider: 'mockprov', canonicalSlug: body.model, fallbacksAvailable: [] } } },
      }));
    });
  });
  return new Promise((resolve) => srv.listen(port, '127.0.0.1', () => resolve({ srv, state })));
}

async function waitReady(url, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { if ((await fetch(url)).ok) return true; } catch { /* 还没起来 */ }
    await sleep(100);
  }
  return false;
}

let mock = null;
let proxy = null;
let dataDir = null;

try {
  const mockPort = await freePort();
  const proxyPort = await freePort();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cps-override-test-'));
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({
    port: proxyPort,
    upstreamBase: `http://127.0.0.1:${mockPort}`,
    accounts: [{ name: 'test', key: 'sk_test', enabled: true }],
    accountMode: 'single',
    activeAccount: 0,
    knownModels: [MODEL],
    perModel: { [MODEL]: { upstream: OVERRIDE, upstreams: [], exclude: [], pinMode: 'strict', sort: null, upstreamModel: OVERRIDE } },
  }, null, 2));

  mock = await startMockUpstream(mockPort);

  const outFd = fs.openSync(path.join(dataDir, 'proxy.out'), 'w');
  const errFd = fs.openSync(path.join(dataDir, 'proxy.err'), 'w');
  proxy = spawn(process.execPath, ['server.js'], {
    cwd: REPO_ROOT,
    env: { ...process.env, DATA_DIR: dataDir, BIND_HOST: '127.0.0.1' },
    stdio: ['ignore', outFd, errFd],
  });
  fs.closeSync(outFd);
  fs.closeSync(errFd);

  if (!(await waitReady(`http://127.0.0.1:${proxyPort}/api/meta`))) throw new Error('代理未能在 8s 内启动');
  const base = `http://127.0.0.1:${proxyPort}`;
  const chat = (model) => fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hi' }] }),
  });

  // 1 + 3：覆盖生效 + 响应头
  const res1 = await chat(MODEL);
  const body1 = await res1.json();
  check('覆盖生效：发往上游的 model 被替换为上游模型', mock.state.lastModel === OVERRIDE, `实际上游收到 ${mock.state.lastModel}`);
  check('响应头 X-Cline-Upstream-Model 记录上游模型', res1.headers.get('x-cline-upstream-model') === OVERRIDE, String(res1.headers.get('x-cline-upstream-model')));
  check('响应回读的 canonicalSlug 就是上游模型', body1.provider_metadata?.gateway?.routing?.canonicalSlug === OVERRIDE, JSON.stringify(body1.provider_metadata));

  // 2：未配置的模型原样透传
  const res2 = await chat('another/model');
  await res2.json();
  check('未配置覆盖的模型原样透传', mock.state.lastModel === 'another/model', `实际上游收到 ${mock.state.lastModel}`);
  check('未覆盖时响应头回落到模型名本身', res2.headers.get('x-cline-upstream-model') === 'another/model', String(res2.headers.get('x-cline-upstream-model')));

  // 3b：历史记录
  const hist = await (await fetch(`${base}/api/history`)).json();
  const last = (hist.history || []).find((h) => h.model === MODEL);
  check('请求历史记录了上游模型覆盖', last?.upstreamModel === OVERRIDE && last?.canonical === OVERRIDE, JSON.stringify(last));

  // 4：配置校验与合并
  const post = (perModel) => fetch(`${base}/api/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ perModel }),
  });
  const bad = await post({ [MODEL]: { upstreams: [], exclude: [], upstreamModel: 'deepseek v4.1 flash' } });
  const badBody = await bad.json();
  check('非法上游模型被拒绝（400）', bad.status === 400 && /上游模型/.test(badBody?.error?.message || ''), `${bad.status} ${JSON.stringify(badBody)}`);

  await post({ [MODEL]: { upstreams: [], exclude: [], pinMode: 'strict', sort: null } });   // 旧版页面：不带该字段
  const cfgA = await (await fetch(`${base}/api/config`)).json();
  check('字段缺失时保留已有覆盖（不会被误清）', cfgA.perModel[MODEL]?.upstreamModel === OVERRIDE, JSON.stringify(cfgA.perModel[MODEL]));

  await post({ [MODEL]: { upstreams: [], exclude: [], pinMode: 'strict', sort: null, upstreamModel: '' } });
  const cfgB = await (await fetch(`${base}/api/config`)).json();
  check('显式置空 = 清除覆盖', cfgB.perModel[MODEL]?.upstreamModel === null, JSON.stringify(cfgB.perModel[MODEL]));
  await post({ [MODEL]: { upstreams: [], exclude: [], pinMode: 'strict', sort: null, upstreamModel: OVERRIDE } });

  // 5：探测只增不删
  const probe = () => fetch(`${base}/api/probe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: MODEL }),
  }).then((r) => r.json());
  const p1 = await probe();
  check('探测能拿到渠道清单（假上游通道正常时）', Array.isArray(p1.upstreams) && p1.upstreams.includes('alpha') && p1.upstreams.includes('beta'), JSON.stringify(p1.upstreams));
  mock.state.harvestMode = 'none';
  const p2 = await probe();
  check('探测拿不到清单时保留上次渠道（不再清成 0）', Array.isArray(p2.upstreams) && p2.upstreams.includes('alpha') && p2.upstreams.includes('beta'), JSON.stringify(p2.upstreams));
  check('探测结果标记本次新增为 0', p2.freshUpstreams === 0, String(p2.freshUpstreams));

  // 探测跟随覆盖 + 私有单渠道识别
  await post({ [MODEL]: { upstreams: [], exclude: [], pinMode: 'strict', sort: null, upstreamModel: 'private/xxx-contributor' } });
  const p3 = await probe();
  check('探测跟随上游模型覆盖（打在上游模型上）', mock.state.lastModel === 'private/xxx-contributor', String(mock.state.lastModel));
  check('探测结果记录了实际探测目标', p3.probeTarget === 'private/xxx-contributor', String(p3.probeTarget));
  check('私有单渠道被标记（privateChannel）', p3.privateChannel === true && p3.canonicalSlug === 'private/xxx-contributor', `${p3.privateChannel} ${p3.canonicalSlug}`);

  if (proxy.exitCode !== null) {
    const err = fs.readFileSync(path.join(dataDir, 'proxy.err'), 'utf8');
    console.error(err.split('\n').slice(0, 14).join('\n'));
  }
} catch (e) {
  failures++;
  console.error(`✗ 测试自身异常：${e.message}`);
} finally {
  try { proxy?.kill(); } catch { /* 已退出 */ }
  try { mock?.srv.close(); } catch { /* 已关闭 */ }
  await sleep(300);
  if (dataDir && !KEEP_LOGS && !failures) {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  } else if (dataDir) {
    console.log(`· 日志留在：${dataDir}`);
  }
}

console.log(failures ? `✗ ${failures} 项断言失败` : '✓ 全部断言通过');
process.exit(failures ? 1 : 0);
