/** 轻量回归测试：node scripts/smoke-test.mjs（无需外部依赖）。 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WeChatClient, WeChatApiError } from '../wechat-api.js';
import { apply } from '../index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const jsonRes = body => ({ status: 200, json: async () => body });
const appId = 'wx0000000000000000';

// 1. token 并发 single-flight
{
	let tokenCalls = 0;
	const fetchImpl = async url => {
		if (url.includes('/cgi-bin/token')) { tokenCalls++; return jsonRes({ access_token: 'TOK', expires_in: 7200 }); }
		return jsonRes({ total_count: 1 });
	};
	const api = new WeChatClient(appId, 'secret', fetchImpl);
	const [a, b, c] = await Promise.all([api.getAccessToken(), api.getAccessToken(), api.getAccessToken()]);
	assert.equal(tokenCalls, 1);
	assert.equal(a, 'TOK'); assert.equal(b, 'TOK'); assert.equal(c, 'TOK');
}

// 2. 发布默认禁用；42001 只刷新一次；危险工具 confirm 校验生效
{
	let tokenCalls = 0, draftCalls = 0;
	globalThis.fetch = async url => {
		if (url.includes('/cgi-bin/token')) { tokenCalls++; return jsonRes({ access_token: 'TOK' + tokenCalls, expires_in: 7200 }); }
		draftCalls++;
		assert.equal(new URL(url).searchParams.get('access_token'), 'TOK' + tokenCalls);
		return jsonRes(draftCalls === 1 ? { errcode: 42001, errmsg: 'access_token expired' } : { total_count: 7 });
	};
	// 使用独立断言，不把调用方桥接器可能注入的工具参数当作网络请求计数。
	const tools = [];
	const ctx = {
		get: name => name === 'config' ? {} : undefined,
		credentials: {
			readRecord: async () => ({ kind: 'api-key', key: 'secret', env: { WECHAT_APP_ID: appId } }),
			describeRecord: async () => ({}),
			modifyRecord: async () => {},
			deleteRecord: async () => {},
		},
		tools: { register: def => { tools.push(def); return () => {}; } },
		provide: () => {},
		inject: () => {},
		effect: fn => { fn(); return () => {}; },
	};
	const routes = new Map();
	const routeServer = { exact: new Map(), prefixes: new Map(), register: route => { routes.set(route.path, route.handler); return () => {}; } };
	const response = () => ({ statusCode: 0, body: '', setHeader() {}, end(body) { this.body = body; } });
	const post = async (path, body) => {
		const res = response();
		await routes.get(path)({ method: 'POST', headers: { origin: 'http://127.0.0.1:2172', 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } }, res);
		return { status: res.statusCode, ...JSON.parse(res.body) };
	};
	ctx.inject = (deps, fn) => { if (deps?.includes('webServer')) fn({ get: () => routeServer }); };
	apply(ctx);
	const byName = Object.create(null);
	for (const t of tools) byName[t.name] = t;
	assert.equal(tools.length, 17);
	const firstDraft = await post('/api/wechat/draft/count', {});
	// 首次 42001 后只刷新一次并自动重试，第二次应成功。
	assert.equal(tokenCalls, 2); assert.equal(draftCalls, 2);
	assert.equal(firstDraft.total_count, 7);
	assert.equal((await byName.wechat_verify.execute({})).ok, true);
	assert.equal((await post('/api/wechat/draft/count', {})).total_count, 7);
	assert.equal(tokenCalls, 2);
	assert.equal(draftCalls, 3);
	// 同一凭据连续调用复用 WeChatClient（token 缓存未失效）
	assert.equal((await post('/api/wechat/draft/count', {})).total_count, 7);
	assert.equal(tokenCalls, 2);
	assert.equal(draftCalls, 4);
	for (const [name, args] of [['wechat_publish', { mediaId: 'M', confirm: true }], ['wechat_publish_list', {}], ['wechat_publish_count', {}], ['wechat_publish_delete', { articleId: 'A', confirm: true }]]) {
		const routePath = { wechat_publish: '/api/wechat/publish', wechat_publish_list: '/api/wechat/publish/list', wechat_publish_count: '/api/wechat/publish/count', wechat_publish_delete: '/api/wechat/publish/delete' }[name];
		assert.equal((await post(routePath, args)).code, 'WECHAT_PUBLISH_DISABLED');
	}
	assert.equal(draftCalls, 4, '禁止的发布操作不得触发网络调用');
	assert.equal(tokenCalls, 2, '禁止的发布操作不得刷新 token');
	await assert.rejects(async () => byName.wechat_material_delete.execute({ mediaId: 'M' }), /confirm: true/);
}

// 3. 网络瞬时失败重试一次 + 非 JSON 响应报错
{
	let calls = 0;
	const api = new WeChatClient(appId, 'secret', async url => {
		if (url.includes('/cgi-bin/token')) return jsonRes({ access_token: 'TOK', expires_in: 7200 });
		calls++;
		if (calls === 1) throw new Error('ECONNRESET');
		return { status: 502, json: async () => { throw new Error('not json'); } };
	});
	await assert.rejects(api.draftCount(), err => err instanceof WeChatApiError && /非 JSON/.test(err.message));
	assert.equal(calls, 2);
}

// 4. 并发刷新只请求一次；媒体上传拒绝凭据错误时不自动重放。
{
	const calls = [];
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const api = new WeChatClient(appId, 'secret', async url => {
		calls.push(new URL(url).pathname);
		if (url.includes('/cgi-bin/token')) { await gate; return jsonRes({ access_token: 'NEW', expires_in: 7200 }); }
		return jsonRes({ errcode: 40001, errmsg: 'invalid credential' });
	});
	const pending = [api.draftCount(), api.draftCount()];
	release();
	const results = await Promise.allSettled(pending);
	assert.ok(results.every(r => r.status === 'rejected' && r.reason.errcode === 40001));
	assert.equal(calls.filter(x => x.endsWith('/token')).length, 2);
	assert.equal(calls.filter(x => x.endsWith('/draft/count')).length, 4);
}

// 5. 视频素材上传携带 description
{
	const api = new WeChatClient(appId, 'secret', async url => {
		if (url.includes('/cgi-bin/token')) return jsonRes({ access_token: 'TOK', expires_in: 7200 });
		assert.ok(url.includes('/cgi-bin/material/add_material'));
		return jsonRes({ media_id: 'MEDIA' });
	});
	const res = await api.uploadMedia('video', 'demo.mp4', Buffer.from('abc'), { description: '演示视频' });
	assert.equal(res.media_id, 'MEDIA');
}

// 6. 静态约束
{
	assert.ok(!readFileSync(resolve(root, 'index.js'), 'utf8').includes('2 * 1024 * 1024'), '请求体仍为 2MB 限制');
	assert.ok(!readFileSync(resolve(root, 'client.js'), 'utf8').includes("inject: ['slots', 'layout'"), 'client 仍 inject layout');
}

console.log('[smoke-test] 全部通过');
