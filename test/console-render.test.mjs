// 回归测试：控制台页面脚本能否正常渲染（无浏览器）
//
// 用法：node test/console-render.test.mjs
// 用最小 DOM 桩执行 public/index.html 里的内联脚本，验证上游模型覆盖 / 私有单渠道 / 探测提示
// 等控件确实渲染出来，且脚本执行不抛异常（没有 Playwright 也能守住前端回归）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HTML = path.join(REPO_ROOT, 'public', 'index.html');
const html = fs.readFileSync(HTML, 'utf8');
const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];

const registry = new Map();
const mkEl = (key) => {
  const el = {
    _key: key, _html: '', textContent: '', value: '', style: {}, dataset: {}, type: 'text', checked: false, open: false,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    set innerHTML(v) { this._html = String(v); },
    get innerHTML() { return this._html; },
    querySelector: (s) => mkEl(s), querySelectorAll: () => [], addEventListener() {}, setAttribute() {}, getAttribute: () => null,
    closest: () => mkEl('closest'), replaceWith() {}, focus() {}, appendChild() {}, remove() {},
    get firstElementChild() { return mkEl('child'); },
    get cells() { return [mkEl('c0'), mkEl('c1'), mkEl('c2'), mkEl('c3'), mkEl('c4'), mkEl('c5'), mkEl('c6')]; },
  };
  return el;
};

globalThis.document = {
  querySelector: (s) => { if (!registry.has(s)) registry.set(s, mkEl(s)); return registry.get(s); },
  querySelectorAll: () => [],
  createElement: (t) => mkEl('created:' + t),
  activeElement: null,
};
globalThis.localStorage = { getItem: () => '', setItem() {} };
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: () => Promise.resolve() } }, configurable: true });

const DATA = {
  proxyBase: 'http://127.0.0.1:3123/v1',
  catalogCount: 2,
  catalog: ['deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash:batch'],
  officialFetch: { ts: Date.now(), sources: ['cline.api'], added: [] },
  subscription: [
    {
      id: 'cline-pass/deepseek-v4.1-flash',
      config: { upstream: null, upstreams: [], exclude: [], pinMode: 'strict', sort: null, upstreamModel: 'deepseek/deepseek-v4.1-flash' },
      meta: {
        ok: true, pipeline: 'planner', pinnable: true, privateChannel: true, freshUpstreams: 0, probedAt: Date.now(),
        canonicalSlug: 'private/deepseek-v4p1-flash-contributor', lastProvider: 'openai-compatible-private', lastMs: 4076,
        upstreams: ['deepseek', 'baseten'], upstreamStatus: { deepseek: { status: 'ok' } }, upstreamDetail: {}, tier0: [],
      },
    },
  ],
};

const payload = (url) => {
  if (url.includes('/api/meta')) return { authRequired: false, configured: true };
  if (url.includes('/api/models')) return DATA;
  if (url.includes('/api/accounts')) return { accounts: [{ name: '账号1', key: 'sk_x', enabled: true }], mode: 'single', active: 0, stats: {} };
  if (url.includes('/api/security')) return { proxyKey: '', publicBaseUrl: '', authRequired: false, exposeCatalog: false };
  if (url.includes('/api/history')) return { history: [{ ts: Date.now(), model: 'cline-pass/deepseek-v4.1-flash', account: '账号1', provider: 'alibaba', canonical: 'deepseek/deepseek-v4.1-flash', upstreamModel: 'deepseek/deepseek-v4.1-flash', ms: 1200, stream: true, attempts: ['auto'] }] };
  return {};
};
globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => payload(String(url)) });

let failures = 0;
const check = (name, ok, extra = '') => {
  if (ok) console.log(`✓ ${name}`);
  else { failures++; console.error(`✗ ${name}${extra ? ' —— ' + extra : ''}`); }
};

try {
  const mod = await import(`data:text/javascript;base64,${Buffer.from(script, 'utf8').toString('base64')}`);
  void mod;
  await new Promise((r) => setTimeout(r, 300));
  const sub = registry.get('#subBody')?.innerHTML || '';
  const hist = registry.get('#histBody')?.innerHTML || '';
  check('页脚脚本执行未抛异常，主表已渲染', sub.includes('cline-pass/deepseek-v4.1-flash'), sub.slice(0, 200));
  check('渲染出私有单渠道标记', sub.includes('私有单渠道·网关已改绑'));
  check('渲染出覆盖徽章', sub.includes('覆盖 → deepseek/deepseek-v4.1-flash'));
  check('渲染出上游模型输入框与按钮', sub.includes('class="uminput mono"') && sub.includes('saveUpstreamModel(') && sub.includes('clearUpstreamModel('));
  check('渲染出手动添加上游入口', sub.includes('class="up-add"') && sub.includes('addUpstream('));
  check('上游面板含 planner 忽略钉上游的说明', sub.includes('planner(Vercel) 管道会忽略钉上游') || sub.includes('已忽略 provider 偏好'));
  check('渠道清单只增不删的提示存在', sub.includes('本次探测未返回清单，已保留上次结果'));
  check('历史表记录了上游模型覆盖', hist.includes('deepseek/deepseek-v4.1-flash'));
  check('目录表渲染正常', (registry.get('#catBody')?.innerHTML || '').includes('deepseek/deepseek-v4.1-flash'));
} catch (e) {
  failures++;
  console.error(`✗ 脚本执行抛异常：${e.message}`);
}

console.log(failures ? `✗ ${failures} 项失败` : '✓ 控制台脚本冒烟通过');
process.exit(failures ? 1 : 0);
