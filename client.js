/**
 * 微信公众号管理插件 — Client 半边（侧边栏入口 + 主面板）。
 *
 * 所有写操作都经本地 HTTP 路由 /api/wechat/* 调用 Host 侧同一服务对象，
 * 不在浏览器直接访问微信接口，也不接触 AppSecret。
 */

window.__ModuleLoader__.load({
	id: '@mysterycode-liwen/dsh-wechat-official-account',
	factory(require) {
		const React = require('react');
		const { useState, useEffect, useCallback, useRef } = React;
		const h = React.createElement;

		const PANEL_ID = 'wechat';
		const API = '/api/wechat';

		async function api(path, options = {}) {
			const { method = 'GET', body } = options;
			const init = { method, headers: {} };
			if (body !== undefined) {
				init.headers['Content-Type'] = 'application/json';
				init.body = JSON.stringify(body);
			}
			const res = await fetch(API + path, init);
			let data;
			try { data = await res.json(); } catch { data = {}; }
			if (!res.ok || data.error) {
				const err = new Error(data.error || `请求失败（HTTP ${res.status}）`);
				err.errcode = data.errcode;
				throw err;
			}
			return data;
		}

		/* vault-bridge-client — 侧边栏「凭据保险箱」加密桥客户端（零依赖）。
		 * 只使用 window.crypto.subtle / btoa / atob / TextEncoder / TextDecoder。
		 * 真实密钥只存在于保险箱自己的 localStorage；Host 侧仅能读到脱敏元数据，
		 * 因此读取真实 AppSecret 必须走浏览器侧这个桥。未安装保险箱时
		 * isAvailable() 为 false、query() 抛 NOT_INSTALLED，调用方静默降级。
		 * 每次查询临时协商 ECDH(P-256)+AES-GCM 会话密钥，一次性、60 秒过期。
		 */
		function createVaultV1Client(options) {
			options = options || {};
			// 插件申报的身份。保险箱只返回「可访问插件」列表包含此 id 的凭据。
			var callerId = typeof options.callerId === 'string' && options.callerId.trim() ? options.callerId.trim() : '';
			var win = options.window || (typeof window !== 'undefined' ? window : null);
			var BRIDGE_KEY = '@mysterycode-liwen/dsh-credential-vault/bridge/v1';
			var REGISTRY_KEY = '@mysterycode-liwen/dsh-credential-vault/registry/v1';
			// 创建时把自己登记进保险箱「可访问插件」下拉，无需改动保险箱本身。
			function selfRegister() {
				try {
					if (!win) return;
					var g = win[REGISTRY_KEY];
					if (!g || !Array.isArray(g.plugins)) { g = { version: 1, plugins: [] }; win[REGISTRY_KEY] = g; }
					if (!callerId) return;
					var label = (typeof options.label === 'string' && options.label.trim()) ? options.label.trim() : callerId;
					for (var i = 0; i < g.plugins.length; i++) {
						if (g.plugins[i] && g.plugins[i].id === callerId) return;
					}
					g.plugins.push({ id: callerId, label: label });
				} catch (e) {}
			}
			function cryptoObj() {
				return (win && win.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto) || null;
			}
			function subtle() {
				var c = cryptoObj();
				return c && c.subtle ? c.subtle : null;
			}
			function randomFill(bytes) {
				var c = cryptoObj();
				if (!c || !c.getRandomValues) throw new Error('NO_CRYPTO');
				c.getRandomValues(bytes);
				return bytes;
			}
			function toB64u(bytes) {
				var s = '';
				for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
				var btoaFn = options.btoa || (typeof btoa === 'function' ? btoa : (win && win.btoa));
				return btoaFn(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
			}
			function fromB64u(str) {
				var s = String(str).replace(/-/g, '+').replace(/_/g, '/');
				while (s.length % 4) s += '=';
				var atobFn = options.atob || (typeof atob === 'function' ? atob : (win && win.atob));
				var bin = atobFn(s), out = new Uint8Array(bin.length);
				for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
				return out;
			}
			function enc(str) { return new TextEncoder().encode(str); }
			function dec(bytes) { return new TextDecoder().decode(bytes); }
			function bridge() {
				if (!win || !win[BRIDGE_KEY]) return null;
				var b = win[BRIDGE_KEY];
				return b && b.version === 1 && typeof b.hello === 'function' && typeof b.query === 'function' ? b : null;
			}
			function generatePair(s) {
				return s.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
			}
			function deriveKey(s, priv, peerJwk) {
				return s.importKey('jwk', peerJwk, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
					.then(function (pub) { return s.deriveBits({ name: 'ECDH', public: pub }, priv, 256); })
					.then(function (bits) { return s.importKey('raw', bits, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']); });
			}
			function seal(s, key, obj) {
				var iv = randomFill(new Uint8Array(12));
				return s.encrypt({ name: 'AES-GCM', iv: iv }, key, enc(JSON.stringify(obj)))
					.then(function (ct) { return { iv: toB64u(iv), ciphertext: toB64u(new Uint8Array(ct)) }; });
			}
			function open(s, key, payload) {
				if (!payload || typeof payload.iv !== 'string' || typeof payload.ciphertext !== 'string') {
					return Promise.reject(new Error('BAD_CIPHERTEXT'));
				}
				return s.decrypt({ name: 'AES-GCM', iv: fromB64u(payload.iv) }, key, fromB64u(payload.ciphertext))
					.then(function (plain) { return JSON.parse(dec(new Uint8Array(plain))); });
			}
			function isAvailable() { return !!bridge(); }
			function query(criteria) {
				criteria = criteria || {};
				var b = bridge();
				if (!b) return Promise.reject(new Error('NOT_INSTALLED'));
				var s = subtle();
				if (!s) return Promise.reject(new Error('NO_CRYPTO'));
				var vaultPub, sessionId, priv, aes;
				return Promise.resolve(b.hello())
					.then(function (hello) {
						if (!hello || !hello.sessionId || !hello.publicKeyJwk) throw new Error('BAD_HELLO');
						sessionId = hello.sessionId;
						vaultPub = hello.publicKeyJwk;
						return generatePair(s);
					})
					.then(function (kp) {
						priv = kp.privateKey;
						return s.exportKey('jwk', kp.publicKey);
					})
					.then(function (pubJwk) {
						return deriveKey(s, priv, vaultPub).then(function (key) {
							aes = key;
							return seal(s, aes, {
								category: criteria.category || 'all',
								title: criteria.title || '',
								limit: criteria.limit || 100,
								callerId: callerId
							}).then(function (sealed) {
								return b.query({
									sessionId: sessionId,
									publicKeyJwk: pubJwk,
									iv: sealed.iv,
									ciphertext: sealed.ciphertext
								});
							});
						});
					})
					.then(function (result) {
						if (!result) throw new Error('NO_RESPONSE');
						if (result.error) throw new Error(result.error);
						return open(s, aes, result);
					})
					.then(function (plain) { return plain && Array.isArray(plain.entries) ? plain.entries : []; });
			}
			function secretOf(entry) {
				if (!entry) return '';
				var keys = ['password', 'keyValue', 'apiKey', 'content', 'appSecret', 'token', 'encodingAesKey', 'uploadKey'];
				for (var i = 0; i < keys.length; i++) {
					if (typeof entry[keys[i]] === 'string' && entry[keys[i]]) return entry[keys[i]];
				}
				return '';
			}
			selfRegister();
			return { version: 1, isAvailable: isAvailable, query: query, secretOf: secretOf };
		}

		// ---- 图标组件：宿主给 size，选中态由宿主负责 ----
		function WechatSidebarIcon({ size = 20 }) {
			return h('svg', { width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': true },
				h('path', { fill: 'currentColor', d: 'M18 7C10.9 7 5 11.9 5 18c0 2 .6 3.9 1.7 5.5L5 29l5.9-1.8C13 28.7 15.4 29.5 18 29.5c7.1 0 13-4.9 13-11S25.1 7 18 7z' }),
				h('circle', { fill: 'var(--dsw-alias-bg, #fff)', cx: 13, cy: 17, r: 1.9 }),
				h('circle', { fill: 'var(--dsw-alias-bg, #fff)', cx: 23, cy: 17, r: 1.9 }),
			);
		}

		// ---- 通用小组件 ----
		function Button({ children, onClick, variant = 'default', disabled, type = 'button' }) {
			return h('button', {
				type, onClick, disabled,
				className: `wx-btn wx-btn-${variant}`,
			}, children);
		}

		function Empty({ children }) {
			return h('div', { className: 'wx-empty' }, children);
		}

		function ErrorBar({ message }) {
			return message ? h('div', { className: 'wx-error' }, message) : null;
		}

		function Modal({ title, onClose, children, wide }) {
			return h('div', { className: 'wx-modal-backdrop', onClick: onClose },
				h('div', { className: 'wx-modal' + (wide ? ' wx-modal-wide' : ''), onClick: e => e.stopPropagation() },
					h('div', { className: 'wx-modal-head' },
						h('strong', null, title),
						h('button', { className: 'wx-icon-btn', onClick: onClose, 'aria-label': '关闭' }, '✕'),
					),
					h('div', { className: 'wx-modal-body' }, children),
				),
			);
		}

		function Field({ label, children, hint }) {
			return h('label', { className: 'wx-field' },
				h('span', { className: 'wx-field-label' }, label),
				children,
				hint ? h('span', { className: 'wx-field-hint' }, hint) : null,
			);
		}

		// 错误边界：任一子视图渲染抛错时只显示错误条，不再让整个面板变空白。
		class SafeView extends React.Component {
			constructor(props) { super(props); this.state = { error: null }; }
			static getDerivedStateFromError(error) { return { error }; }
			componentDidCatch(error, info) { console.error('[wechat] render error', error, info); }
			render() {
				if (this.state.error) {
					const m = this.state.error && this.state.error.message ? this.state.error.message : String(this.state.error);
					return h('div', { className: 'wx-error' }, '界面渲染出错：' + m);
				}
				return this.props.children;
			}
		}

		// ---- 各标签页 ----
		function Materials() {
			const [list, setList] = useState([]);
			const [total, setTotal] = useState(0);
			const [offset, setOffset] = useState(0);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState('');
			const [uploadOpen, setUploadOpen] = useState(false);
			const [uploadType, setUploadType] = useState('image');
			const [uploadFile, setUploadFile] = useState(null);
			const [type, setType] = useState('image');
			const fileRef = useRef(null);

			const load = useCallback(async (o = offset) => {
				setBusy(true); setError('');
				try {
					const [data, count] = await Promise.all([
						api(`/material/list?type=${type}&offset=${o}&count=20`),
						api('/material/count'),
					]);
					setList(data.item || []);
					setTotal(count[type + '_count'] || 0);
					setOffset(o);
				} catch (e) { setError(e.message); }
				finally { setBusy(false); }
			}, [offset, type]);

			useEffect(() => { load(0); }, [type]);

			async function doDelete(id) {
				if (!window.confirm('确定删除该素材？此操作不可逆。')) return;
				try { await api('/material/delete', { method: 'POST', body: { mediaId: id } }); await load(offset); }
				catch (e) { setError(e.message); }
			}

			async function doUpload() {
				if (!uploadFile) { setError('请先选择文件'); return; }
				setBusy(true); setError('');
				try {
					const base64 = await new Promise((resolve, reject) => {
						const reader = new FileReader();
						reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
						reader.onerror = reject;
						reader.readAsDataURL(uploadFile);
					});
					await api('/material/upload', { method: 'POST', body: { type: uploadType, filename: uploadFile.name, bytesBase64: base64 } });
					setUploadOpen(false); setUploadFile(null);
					await load(0);
				} catch (e) { setError(e.message); }
				finally { setBusy(false); }
			}

			return h('div', { className: 'wx-section' },
				h('div', { className: 'wx-toolbar' },
					h('select', { value: type, onChange: e => setType(e.target.value) },
						h('option', { value: 'image' }, '图片'),
						h('option', { value: 'voice' }, '语音'),
						h('option', { value: 'video' }, '视频'),
						h('option', { value: 'thumb' }, '缩略图'),
					),
					h('span', { className: 'wx-muted' }, `共 ${total} 个`),
					h('div', { className: 'wx-spacer' }),
					h(Button, { variant: 'primary', onClick: () => setUploadOpen(true) }, '上传素材'),
				),
				h(ErrorBar, { message: error }),
				busy ? h('div', { className: 'wx-muted' }, '加载中…') : null,
				list.length === 0 && !busy ? h(Empty, null, '暂无素材') : null,
				h('div', { className: 'wx-grid' }, list.map(item =>
					h('div', { className: 'wx-card', key: item.media_id },
						type === 'image' && item.url ? h('img', { src: item.url, alt: item.name || '', className: 'wx-thumb' }) : null,
						h('div', { className: 'wx-card-title', title: item.name }, item.name || '(无名称)'),
						h('div', { className: 'wx-muted wx-small' }, item.update_time ? new Date(item.update_time * 1000).toLocaleString() : ''),
						h('div', { className: 'wx-card-actions' },
							h(Button, { variant: 'danger', onClick: () => doDelete(item.media_id) }, '删除'),
						),
					),
				)),
				h('div', { className: 'wx-pager' },
					h(Button, { disabled: offset === 0 || busy, onClick: () => load(Math.max(0, offset - 20)) }, '上一页'),
					h('span', { className: 'wx-muted' }, `第 ${Math.floor(offset / 20) + 1} 页`),
					h(Button, { disabled: offset + 20 >= total || busy, onClick: () => load(offset + 20) }, '下一页'),
				),
				uploadOpen ? h(Modal, { title: '上传素材', onClose: () => setUploadOpen(false) },
					h(Field, { label: '素材类型' },
						h('select', { value: uploadType, onChange: e => setUploadType(e.target.value) },
							h('option', { value: 'image' }, '图片'),
							h('option', { value: 'voice' }, '语音'),
							h('option', { value: 'thumb' }, '缩略图'),
							h('option', { value: 'video' }, '视频'),
						),
					),
					h(Field, { label: '选择文件' },
						h('input', {
							ref: fileRef, type: 'file',
							accept: uploadType === 'image' ? 'image/*' : undefined,
							onChange: e => setUploadFile(e.target.files[0] || null),
						}),
					),
					h('div', { className: 'wx-modal-foot' },
						h(Button, { onClick: () => setUploadOpen(false) }, '取消'),
						h(Button, { variant: 'primary', onClick: doUpload, disabled: busy || !uploadFile }, '上传'),
					),
				) : null,
			);
		}

		function readFileBase64(file) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
				reader.onerror = reject;
				reader.readAsDataURL(file);
			});
		}

		// 富文本白名单清洗：防止粘贴外部 HTML 带入脚本、事件属性或 javascript: 链接。
		function sanitizeHtml(html) {
			const src = String(html || '');
			if (typeof DOMParser === 'undefined') return src;
			const doc = new DOMParser().parseFromString(src, 'text/html');
			const allow = new Set(['P', 'BR', 'DIV', 'SPAN', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'STRIKE',
				'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'HR', 'A', 'IMG',
				'TABLE', 'THEAD', 'TBODY', 'TR', 'TD', 'TH', 'FIGURE', 'FIGCAPTURE']);
			const walk = node => {
				for (const child of Array.from(node.children || [])) {
					if (!allow.has(child.tagName)) { child.remove(); continue; }
					for (const attr of Array.from(child.attributes)) {
						const n = attr.name.toLowerCase();
						const v = attr.value.trim();
						const ok = (n === 'href' && child.tagName === 'A' && /^https?:\/\//i.test(v))
							|| (n === 'src' && child.tagName === 'IMG' && /^https?:\/\//i.test(v))
							|| (n === 'alt' && child.tagName === 'IMG')
							|| (n === 'style' && !/expression|url\s*\(/i.test(v))
							|| n === 'colspan' || n === 'rowspan';
						if (!ok) child.removeAttribute(attr.name);
					}
					if (child.tagName === 'A') child.setAttribute('rel', 'noopener noreferrer');
					walk(child);
				}
			};
			walk(doc.body);
			return doc.body.innerHTML;
		}

		// 所见即所得正文编辑器（contentEditable + execCommand，无外部依赖）。
		// 父组件用 key={index} 强制切换文章时重新挂载，避免光标跳动。
		function RichEditor({ value, onChange }) {
			const ref = useRef(null);
			const imgRef = useRef(null);
			const savedRange = useRef(null);

			useEffect(() => {
				if (ref.current) ref.current.innerHTML = value || '';
			}, []);

			function sync() {
				if (ref.current) onChange(sanitizeHtml(ref.current.innerHTML));
			}
			function exec(cmd, arg) {
				ref.current?.focus();
				document.execCommand(cmd, false, arg);
				sync();
			}
			function saveSelection() {
				const sel = window.getSelection();
				if (sel && sel.rangeCount && ref.current?.contains(sel.anchorNode)) {
					savedRange.current = sel.getRangeAt(0).cloneRange();
				}
			}
			function restoreSelection() {
				const sel = window.getSelection();
				if (savedRange.current && sel) {
					sel.removeAllRanges();
					sel.addRange(savedRange.current);
				}
			}
			async function insertImage(file) {
				if (!file) return;
				restoreSelection();
				try {
					const base64 = await readFileBase64(file);
					const r = await api('/upload-content-image', { method: 'POST', body: { filename: file.name, bytesBase64: base64 } });
					const url = r.url || r.data?.url;
					if (!url) throw new Error('上传图片未返回 URL');
					restoreSelection();
					exec('insertHTML', `<img src="${url}" alt="${(file.name || '').replace(/"/g, '')}" style="max-width:100%"/>`);
				} catch (e) {
					window.alert('图片上传失败：' + e.message);
				}
				if (imgRef.current) imgRef.current.value = '';
			}

			const tools = [
				{ label: 'B', title: '加粗', cmd: 'bold', style: { fontWeight: 700 } },
				{ label: 'I', title: '斜体', cmd: 'italic', style: { fontStyle: 'italic' } },
				{ label: 'U', title: '下划线', cmd: 'underline', style: { textDecoration: 'underline' } },
				{ label: 'H2', title: '标题', cmd: 'formatBlock', arg: 'h2' },
				{ label: 'H3', title: '小标题', cmd: 'formatBlock', arg: 'h3' },
				{ label: 'P', title: '正文', cmd: 'formatBlock', arg: 'p' },
				{ label: '≡', title: '无序列表', cmd: 'insertUnorderedList' },
				{ label: '1.', title: '有序列表', cmd: 'insertOrderedList' },
				{ label: '❝', title: '引用', cmd: 'formatBlock', arg: 'blockquote' },
				{ label: '—', title: '分割线', cmd: 'insertHTML', arg: '<hr/>' },
			];

			return h('div', { className: 'wx-rich' },
				h('div', { className: 'wx-rich-toolbar' },
					tools.map(t => h('button', {
						type: 'button', key: t.title, title: t.title, className: 'wx-rich-tool',
						style: t.style || undefined,
						onMouseDown: e => { e.preventDefault(); exec(t.cmd, t.arg); },
					}, t.label)),
					h('button', {
						type: 'button', title: '链接', className: 'wx-rich-tool',
						onMouseDown: e => {
							e.preventDefault();
							const url = window.prompt('请输入链接地址（http/https）');
							if (url && /^https?:\/\//i.test(url.trim())) exec('createLink', url.trim());
							else if (url) window.alert('仅支持 http:// 或 https:// 链接。');
						},
					}, '🔗'),
					h('button', {
						type: 'button', title: '插入图片', className: 'wx-rich-tool',
						onMouseDown: e => { e.preventDefault(); saveSelection(); imgRef.current?.click(); },
					}, '🖼'),
					h('button', {
						type: 'button', title: '撤销', className: 'wx-rich-tool',
						onMouseDown: e => { e.preventDefault(); exec('undo'); },
					}, '↶'),
					h('button', {
						type: 'button', title: '重做', className: 'wx-rich-tool',
						onMouseDown: e => { e.preventDefault(); exec('redo'); },
					}, '↷'),
					h('button', {
						type: 'button', title: '清除格式', className: 'wx-rich-tool',
						onMouseDown: e => { e.preventDefault(); exec('removeFormat'); },
					}, '⌫'),
					h('input', {
						ref: imgRef, type: 'file', accept: 'image/*', style: { display: 'none' },
						onChange: e => insertImage(e.target.files[0] || null),
					}),
				),
				h('div', {
					ref: ref, className: 'wx-rich-area', contentEditable: true, suppressContentEditableWarning: true,
					onInput: sync, onBlur: sync,
				}),
			);
		}

		function Drafts({ onPublished, publishEnabled }) {
			const [list, setList] = useState([]);
			const [total, setTotal] = useState(0);
			const [offset, setOffset] = useState(0);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState('');
			const [editor, setEditor] = useState(null); // { mediaId?, articles:[...], savedCount, signature }
			const [active, setActive] = useState(0); // 当前编辑的文章序号
			const [preview, setPreview] = useState(false);
			const [busyEdit, setBusyEdit] = useState(false);
			const [covers, setCovers] = useState([]);

			const loadCovers = useCallback(async () => {
				try {
					const data = await api('/material/list?type=image&offset=0&count=100');
					setCovers(data.item || []);
				} catch (e) { /* 素材加载失败不影响草稿编辑，下拉框留空 */ }
			}, []);

			const load = useCallback(async (o = offset) => {
				setBusy(true); setError('');
				try {
					const [data, count] = await Promise.all([api(`/draft/list?offset=${o}&count=20`), api('/draft/count')]);
					setList(data.item || []);
					setTotal(count.total_count || 0);
					setOffset(o);
				} catch (e) { setError(e.message); }
				finally { setBusy(false); }
			}, [offset]);

			useEffect(() => { load(0); }, []);

			function blankArticle() {
				return {
					title: '', author: '', digest: '', content: '', coverMediaId: '',
					contentSourceUrl: '', showCoverPic: true, needOpenComment: false, onlyFansCanComment: false,
					article_id: '',
				};
			}
			function fromWeChat(a) {
				return {
					title: a.title || '', author: a.author || '', digest: a.digest || '',
					content: a.content || '', coverMediaId: a.thumb_media_id || '',
					contentSourceUrl: a.content_source_url || '',
					showCoverPic: a.show_cover_pic !== 0,
					needOpenComment: !!a.need_open_comment,
					onlyFansCanComment: !!a.only_fans_can_comment,
					article_id: a.article_id || '',
				};
			}

			async function openEdit(item) {
				try {
					setError(''); setPreview(false); setActive(0);
					loadCovers();
					const full = await api('/draft/get', { method: 'POST', body: { mediaId: item.media_id } });
					const items = full.news_item || [];
					if (!items.length) throw new Error('草稿文章列表为空，已取消编辑以避免覆盖。');
					setEditor({ mediaId: item.media_id, articles: items.map(fromWeChat), savedCount: items.length, signature: items.map(a => a.article_id || '') });
				} catch (e) { setError(e.message); }
			}

			function openCreate() {
				loadCovers(); setPreview(false); setActive(0);
				setEditor({ mediaId: '', articles: [blankArticle()], savedCount: 0, signature: [] });
			}

			function updateArticle(idx, fields) {
				setEditor(e => ({ ...e, articles: e.articles.map((a, i) => i === idx ? { ...a, ...fields } : a) }));
			}
			function articlePayload(a) {
				const { article_id, ...fields } = a;
				return fields;
			}
			function dirtyArticles(editor) {
				return editor.articles.filter((a, i) => a.title || a.content || a.coverMediaId || (!editor.mediaId && i === 0) || (editor.mediaId && editor.signature?.[i]));
			}
			function addArticle() {
				if (editor.articles.length >= 8) { setError('一篇草稿最多 8 篇文章'); return; }
				if (!editor.mediaId && editor.articles.some(a => !a.title && !a.content && !a.coverMediaId)) { setActive(editor.articles.findIndex(a => !a.title && !a.content && !a.coverMediaId)); setPreview(false); return; }
				setEditor(e => ({ ...e, articles: [...e.articles, blankArticle()] }));
				setActive(editor.articles.length);
				setPreview(false);
			}
			function removeArticle(idx) {
				if (editor.articles.length <= 1) { setError('草稿至少需要一篇文章'); return; }
				if (active < editor.savedCount) { setError('不能删除已保存的文章；可清空标题、正文和封面后再保存，或核对后删除整份草稿。'); return; }
				if (!window.confirm('确定移除这篇未保存的文章？')) return;
				setEditor(e => ({ ...e, articles: e.articles.filter((_, i) => i !== idx) }));
				setActive(e => Math.min(e, editor.articles.length - 2));
				setPreview(false);
			}
			function moveArticle(idx, dir) {
				const j = idx + dir;
				if (j < 0 || j >= editor.articles.length) return;
				const arr = [...editor.articles];
				[arr[idx], arr[j]] = [arr[j], arr[idx]];
				setEditor(e => ({ ...e, articles: arr }));
				setActive(j);
			}

			async function save() {
				const pending = dirtyArticles(editor);
				if (pending.some(a => !a.title || !a.content)) {
					setActive(editor.articles.indexOf(pending.find(a => !a.title || !a.content)));
					setError('每篇要保存的文章都需填写标题和正文。'); return;
				}
				if (pending.some(a => !a.coverMediaId)) {
					setActive(editor.articles.indexOf(pending.find(a => !a.coverMediaId)));
					setError('每篇要保存的文章都必须选择封面图片：请先在「素材」页上传图片。'); return;
				}
				if (!pending.length) { setError('没有需要保存的改动。'); return; }
				setBusyEdit(true); setError('');
				try {
					const articles = pending.map(articlePayload);
					let saved;
					if (!editor.mediaId) {
						saved = await api('/draft/create', { method: 'POST', body: { articles } });
					} else {
						const structural = articles.length !== editor.savedCount || pending.some(a => a.article_id && editor.signature[editor.articles.indexOf(a)] !== a.article_id);
						if (structural) {
							if (!window.confirm('已改变文章数量或顺序。将新建草稿并尝试删除旧草稿（media_id 会变更），是否继续？')) return;
							saved = await api('/draft/update', { method: 'POST', body: { mediaId: editor.mediaId, articles: editor.articles.map(articlePayload), replaceAll: true } });
						}
						for (const article of pending) {
							await api('/draft/update', { method: 'POST', body: { mediaId: editor.mediaId, index: editor.articles.indexOf(article), ...articlePayload(article) } });
						}
					}
					setEditor(null);
					await load(offset);
					if (saved?.warning) setError(saved.warning);
				} catch (e) { setError(e.message); }
				finally { setBusyEdit(false); }
			}

			async function doDelete(id) {
				if (!window.confirm('确定删除该草稿？此操作不可逆。')) return;
				try { await api('/draft/delete', { method: 'POST', body: { mediaId: id } }); await load(offset); }
				catch (e) { setError(e.message); }
			}

			async function doPublish(id) {
				if (!window.confirm('确定发布该草稿？发布后文章对外可见。')) return;
				try {
					await api('/publish', { method: 'POST', body: { mediaId: id } });
					await load(offset);
					onPublished?.();
				} catch (e) { setError(e.message); }
			}

			return h('div', { className: 'wx-section' },
				h('div', { className: 'wx-toolbar' },
					h('span', { className: 'wx-muted' }, `共 ${total} 篇草稿`),
					h('div', { className: 'wx-spacer' }),
					h(Button, { variant: 'primary', onClick: openCreate }, '新建草稿'),
				),
				h(ErrorBar, { message: error }),
				busy ? h('div', { className: 'wx-muted' }, '加载中…') : null,
				list.length === 0 && !busy ? h(Empty, null, '草稿箱为空') : null,
				h('div', { className: 'wx-list' }, list.map(item =>
					h('div', { className: 'wx-list-item', key: item.media_id },
						h('div', { className: 'wx-item-main' },
							h('div', { className: 'wx-item-title' }, (item.content?.news_item || [])[0]?.title || '(无标题)'),
							h('div', { className: 'wx-muted wx-small' }, (item.content?.news_item || [])[0]?.digest || ''),
						),
						h('div', { className: 'wx-item-actions' },
							h(Button, { onClick: () => openEdit(item) }, '编辑'),
							publishEnabled ? h(Button, { variant: 'primary', onClick: () => doPublish(item.media_id) }, '发布') : null,
							h(Button, { variant: 'danger', onClick: () => doDelete(item.media_id) }, '删除'),
						),
					),
				)),
				h('div', { className: 'wx-pager' },
					h(Button, { disabled: offset === 0 || busy, onClick: () => load(Math.max(0, offset - 20)) }, '上一页'),
					h('span', { className: 'wx-muted' }, `第 ${Math.floor(offset / 20) + 1} 页`),
					h(Button, { disabled: offset + 20 >= total || busy, onClick: () => load(offset + 20) }, '下一页'),
				),
				editor ? h(Modal, { title: editor.mediaId ? '编辑多图文草稿' : '新建多图文草稿', wide: true, onClose: () => setEditor(null) },
					h('div', { className: 'wx-article-tabs' },
						editor.articles.map((a, i) =>
							h('button', {
								type: 'button', key: i,
								className: 'wx-article-tab' + (active === i ? ' active' : ''),
								onClick: () => { setActive(i); setPreview(false); },
							}, `第 ${i + 1} 篇${a.title ? ' · ' + a.title.slice(0, 10) : ''}`),
						),
						h('button', { type: 'button', className: 'wx-article-add', onClick: addArticle, title: '添加一篇文章（最多 8 篇）' }, '+ 添加'),
					),
					(() => {
						const a = editor.articles[active];
						if (!a) return null;
						return h('div', { className: 'wx-article-editor' },
							h('div', { className: 'wx-article-bar' },
								h(Button, { onClick: () => removeArticle(active), variant: 'danger', disabled: editor.articles.length <= 1 }, '删除此篇'),
								h(Button, { onClick: () => moveArticle(active, -1), disabled: active === 0 }, '↑ 上移'),
								h(Button, { onClick: () => moveArticle(active, 1), disabled: active === editor.articles.length - 1 }, '↓ 下移'),
							),
							h(Field, { label: '标题' }, h('input', { type: 'text', value: a.title, onChange: e => updateArticle(active, { title: e.target.value }) })),
							h(Field, { label: '作者' }, h('input', { type: 'text', value: a.author, onChange: e => updateArticle(active, { author: e.target.value }) })),
							h(Field, { label: '摘要' }, h('textarea', { rows: 2, value: a.digest, onChange: e => updateArticle(active, { digest: e.target.value }) })),
							h(Field, { label: '封面图片', hint: '必须是永久图片素材的 media_id（否则微信返回 40007）' },
								h('select', { value: a.coverMediaId, onChange: e => updateArticle(active, { coverMediaId: e.target.value }) },
									h('option', { value: '' }, '请选择封面…'),
									covers.map(m => h('option', { key: m.media_id, value: m.media_id }, m.name || m.media_id)),
								),
								a.coverMediaId && covers.find(m => m.media_id === a.coverMediaId)?.url
									? h('img', { src: covers.find(m => m.media_id === a.coverMediaId).url, alt: '封面预览', className: 'wx-cover-preview' })
									: null,
							),
							h(Field, { label: '原文链接', hint: '可选，填文章原文 URL' },
								h('input', { type: 'text', value: a.contentSourceUrl, onChange: e => updateArticle(active, { contentSourceUrl: e.target.value }), placeholder: 'https://...' }),
							),
							h('div', { className: 'wx-check-row' },
								h('label', null,
									h('input', { type: 'checkbox', checked: !!a.showCoverPic, onChange: e => updateArticle(active, { showCoverPic: e.target.checked }) }),
									' 显示封面',
								),
								h('label', null,
									h('input', { type: 'checkbox', checked: !!a.needOpenComment, onChange: e => updateArticle(active, { needOpenComment: e.target.checked }) }),
									' 开启评论',
								),
								h('label', null,
									h('input', { type: 'checkbox', checked: !!a.onlyFansCanComment, onChange: e => updateArticle(active, { onlyFansCanComment: e.target.checked }) }),
									' 仅粉丝评论',
								),
							),
							h('div', { className: 'wx-field' },
								h('div', { className: 'wx-body-head' },
									h('span', { className: 'wx-field-label' }, '正文'),
									h('div', { className: 'wx-seg' },
										h('button', { type: 'button', className: 'wx-seg-btn' + (preview ? '' : ' active'), onClick: () => setPreview(false) }, '编辑'),
										h('button', { type: 'button', className: 'wx-seg-btn' + (preview ? ' active' : ''), onClick: () => setPreview(true) }, '预览'),
									),
								),
				preview
					? h('div', { className: 'wx-preview', dangerouslySetInnerHTML: { __html: sanitizeHtml(a.content || '<p style="opacity:.5">（暂无正文）</p>') } })
					: h(RichEditor, { key: active, value: a.content, onChange: html => updateArticle(active, { content: html }) }),
							),
						);
					})(),
					h('div', { className: 'wx-modal-foot' },
						h(Button, { onClick: () => setEditor(null) }, '取消'),
						h(Button, { variant: 'primary', onClick: save, disabled: busyEdit }, busyEdit ? '保存中…' : `保存草稿（${editor.articles.length} 篇）`),
					),
				) : null,
			);
		}

		function Published({ publishEnabled }) {
			const [list, setList] = useState([]);
			const [total, setTotal] = useState(0);
			const [offset, setOffset] = useState(0);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState('');
			const [reloadKey, setReloadKey] = useState(0);

			const load = useCallback(async (o = offset) => {
				setBusy(true); setError('');
				try {
					const [data, count] = await Promise.all([api(`/publish/list?offset=${o}&count=20`), api('/publish/count')]);
					setList(data.item || []);
					setTotal(count.total_count || 0);
					setOffset(o);
				} catch (e) {
					setError(e.errcode === 48001
						? '当前公众号未获得此发布接口权限，请检查账号类型、认证及能力开通情况。'
						: e.message);
				}
				finally { setBusy(false); }
			}, [offset, reloadKey]);

			useEffect(() => { if (publishEnabled) load(0); }, [reloadKey, publishEnabled]);

			async function doDelete(id) {
				if (!window.confirm('确定删除该已发布文章？此操作不可逆。')) return;
				try { await api('/publish/delete', { method: 'POST', body: { articleId: id } }); setReloadKey(k => k + 1); }
				catch (e) { setError(e.message); }
			}

			if (!publishEnabled) return h('div', { className: 'wx-section' }, h('p', { className: 'wx-hint-box' }, '本插件尚未启用发布能力，已发布列表和删除入口已停用。素材与草稿操作不受影响。'));
			return h('div', { className: 'wx-section' },
				h('div', { className: 'wx-toolbar' },
					h('span', { className: 'wx-muted' }, `共 ${total} 篇已发布文章`),
				),
				h(ErrorBar, { message: error }),
				busy ? h('div', { className: 'wx-muted' }, '加载中…') : null,
				list.length === 0 && !busy ? h(Empty, null, '暂无已发布文章') : null,
				h('div', { className: 'wx-list' }, list.map(item =>
					h('div', { className: 'wx-list-item', key: item.article_id },
						h('div', { className: 'wx-item-main' },
							h('div', { className: 'wx-item-title' }, (item.content?.news_item || [])[0]?.title || '(无标题)'),
							item.url ? h('a', { className: 'wx-small', href: item.url, target: '_blank', rel: 'noreferrer' }, '查看文章 ↗') : null,
						),
						h('div', { className: 'wx-item-actions' },
							h(Button, { variant: 'danger', onClick: () => doDelete(item.article_id) }, '删除'),
						),
					),
				)),
				h('div', { className: 'wx-pager' },
					h(Button, { disabled: offset === 0 || busy, onClick: () => load(Math.max(0, offset - 20)) }, '上一页'),
					h('span', { className: 'wx-muted' }, `第 ${Math.floor(offset / 20) + 1} 页`),
					h(Button, { disabled: offset + 20 >= total || busy, onClick: () => load(offset + 20) }, '下一页'),
				),
			);
		}

		function Settings({ status, refreshStatus }) {
			const [appId, setAppId] = useState('');
			const [appSecret, setAppSecret] = useState('');
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState('');
			const [msg, setMsg] = useState('');

			// 凭据保险箱加密桥：未安装保险箱时 isAvailable() 为 false，入口自动隐藏，用户无感。
			const vaultRef = useRef(null);
			if (!vaultRef.current) {
				vaultRef.current = createVaultV1Client({ callerId: 'dsh-wechat-official-account', label: '微信公众号' });
			}
			const vaultAvailable = vaultRef.current.isAvailable();
			const [vaultOpen, setVaultOpen] = useState(false);
			const [vaultEntries, setVaultEntries] = useState(null);
			const [vaultBusy, setVaultBusy] = useState(false);
			const [vaultError, setVaultError] = useState('');

			async function openVaultPicker() {
				setVaultOpen(true); setVaultEntries(null); setVaultError(''); setVaultBusy(true);
				try {
					// 查询所有类型：保险箱只返回授权给本插件的凭据，放宽 category 不会越权。
					// 优先取微信公众号类型；账号密码等其他类型里保存的 AppID/AppSecret 同样可用。
					const list = await vaultRef.current.query({ category: 'all', limit: 100 });
					setVaultEntries(list);
				} catch (e) {
					setVaultEntries([]);
					setVaultError(e && e.message ? e.message : String(e));
				} finally { setVaultBusy(false); }
			}

			function pickVault(entry) {
				// AppID 是元数据（不脱敏），AppSecret 是真实值，仅留在内存后写入 Host 凭据记录。
				// 加密桥不返回自定义 env，因此兼容把 AppID 写在 username 或 key 里的常见做法。
				let id = entry.appId || entry.appid || entry.username || entry.env?.WECHAT_APP_ID || '';
				let secret = vaultRef.current.secretOf(entry);
				const combined = /^([^:\s]+):(.+)$/.exec(secret);
				if (combined && !id) { id = combined[1]; secret = combined[2]; }
				if (id) setAppId(id);
				if (secret) setAppSecret(secret);
				setVaultOpen(false);
				setError('');
				setMsg(id && secret ? '已从保险箱填入 AppID 与 AppSecret，请点击「保存凭据」生效。' : '该凭据缺少 AppID（可填在「账号」字段）或 AppSecret，请补全后手动填写。');
			}

			async function save() {
				setBusy(true); setError(''); setMsg('');
				try {
					await api('/credential', { method: 'POST', body: { appId, appSecret } });
					setAppSecret('');
					setMsg('已保存凭据（供公众号接口与 Agent 工具使用）');
					await refreshStatus();
				} catch (e) { setError(e.message); }
				finally { setBusy(false); }
			}

			async function clear() {
				if (!window.confirm('确定清除已保存的 AppID/AppSecret？')) return;
				try { await api('/credential', { method: 'DELETE' }); setMsg('已清除'); await refreshStatus(); }
				catch (e) { setError(e.message); }
			}

			async function verify() {
				setBusy(true); setError(''); setMsg('');
				try { const r = await api('/verify', { method: 'POST', body: {} }); setMsg(`连接成功：${r.account?.appid || '公众号'}`); }
				catch (e) { setError(e.message); }
				finally { setBusy(false); }
			}

			return h('div', { className: 'wx-section wx-settings' },
				h('div', { className: 'wx-status-card' },
					h('span', { className: 'wx-status-dot ' + (status?.configured ? 'on' : 'off') }),
					status?.configured ? '凭据已配置' : '尚未配置凭据',
				),
				h('p', { className: 'wx-muted wx-small' },
					status?.configured && !status?.publishEnabled ? '当前为素材与草稿模式，未启用发布。凭据已配置不代表接口权限已验证。' : '发布需在插件配置中明确启用，且目标账号具备对应权限。',
				),
				h('p', { className: 'wx-muted wx-small' },
					'可从侧边栏「凭据保险箱」加密读取 AppID/AppSecret（需先安装保险箱并授权本插件）；也可手动填写。凭据只安全存储，不发送到微信以外的服务。',
				),
				h(ErrorBar, { message: error }),
				msg ? h('div', { className: 'wx-msg' }, msg) : null,
				h(Field, { label: 'AppID', hint: '公众号设置 → 基本配置 → 开发者ID(AppID)' },
					h('input', { type: 'text', value: appId, onChange: e => setAppId(e.target.value), placeholder: 'wx...' }),
				),
				h(Field, { label: 'AppSecret', hint: '保存后不回显；可从保险箱加密读取或手动填写' },
					h('input', { type: 'password', value: appSecret, onChange: e => setAppSecret(e.target.value), placeholder: '输入 AppSecret' }),
				),
				vaultAvailable ? h(Button, { onClick: openVaultPicker, disabled: busy }, '从保险箱选择') : null,
				h('div', { className: 'wx-toolbar' },
					h(Button, { variant: 'primary', onClick: save, disabled: busy || !appId || !appSecret }, '保存凭据'),
					h(Button, { onClick: verify, disabled: busy || !status?.configured }, '测试连接'),
					h(Button, { variant: 'danger', onClick: clear, disabled: busy || !status?.configured }, '清除'),
				),
				vaultOpen ? h(Modal, { title: '从凭据保险箱选择', onClose: () => setVaultOpen(false) },
					h('p', { className: 'wx-muted wx-small' }, '仅显示已授权本插件访问的凭据；真实 AppSecret 通过加密桥读取，仅留在内存。'),
					vaultBusy ? h('div', { className: 'wx-muted' }, '读取中…') : null,
					h(ErrorBar, { message: vaultError }),
					vaultEntries && vaultEntries.length === 0 ? h('div', { className: 'wx-empty' }, '没有可用的凭据。请在保险箱里编辑凭据，把「可访问插件」设为「微信公众号」。') : null,
					vaultEntries ? h('div', { className: 'wx-list' }, vaultEntries.map((entry, i) =>
						h('button', { key: entry.id || i, className: 'wx-list-item', style: { cursor: 'pointer', textAlign: 'left', background: 'transparent', color: 'inherit', border: '1px solid var(--dsw-alias-border,#333)', borderRadius: 8, padding: '10px 12px' }, onClick: () => pickVault(entry) },
							h('span', { className: 'wx-item-title' }, entry.title || entry.provider || '未命名凭据'),
							h('span', { className: 'wx-muted wx-small' }, (entry.appId || entry.appid || '') + (entry.category ? ' · ' + entry.category : '')),
						),
					)) : null,
				) : null,
				h('div', { className: 'wx-hint-box' },
					h('strong', null, '接入前准备：'),
					h('ul', null,
						h('li', null, '不同账号类型的接口权限不同。发布相关接口默认停用，不以取得 access_token 推断发布权限。'),
						h('li', null, '把本机公网出口 IP 加入「公众号设置 → 基本配置 → IP 白名单」。'),
						h('li', null, '素材、草稿、发布接口均通过官方 API 调用，浏览器不直接访问微信。'),
					),
				),
			);
		}

		// ---- 主面板 ----
		function WechatPanel() {
			const [tab, setTab] = useState('materials');
			const [status, setStatus] = useState(null);

			const refreshStatus = useCallback(async () => {
				try { setStatus(await api('/status')); }
				catch (e) { setStatus({ configured: false, error: e.message }); }
			}, []);
			useEffect(() => { refreshStatus(); }, [refreshStatus]);

			const tabs = [
				{ id: 'materials', label: '素材' },
				{ id: 'drafts', label: '草稿箱' },
				...(status?.publishEnabled ? [{ id: 'published', label: '已发布' }] : []),
				{ id: 'settings', label: '设置' },
			];

			return h('div', { className: 'wx-root' },
				h('div', { className: 'wx-tabs' }, tabs.map(t =>
					h('button', {
						key: t.id, className: 'wx-tab ' + (tab === t.id ? 'active' : ''),
						onClick: () => setTab(t.id),
					}, t.label),
				)),
				h('div', { className: 'wx-content' },
					h(SafeView, { key: tab },
						tab === 'materials' ? h(Materials) : null,
						tab === 'drafts' ? h(Drafts, { publishEnabled: status?.publishEnabled === true }) : null,
						tab === 'published' ? h(Published, { publishEnabled: status?.publishEnabled === true }) : null,
						tab === 'settings' ? h(Settings, { status, refreshStatus }) : null,
					),
				),
			);
		}

		const STYLE = `
.wx-root{display:flex;flex-direction:column;height:100%;font-size:13px;color:var(--dsw-alias-fg,#e6e6e6);position:relative}
.wx-tabs{display:flex;gap:2px;border-bottom:1px solid var(--dsw-alias-border,#333);padding:0 12px;flex:none}
.wx-tab{appearance:none;border:none;background:transparent;color:var(--dsw-alias-fg-muted,#999);padding:10px 12px;cursor:pointer;border-bottom:2px solid transparent}
.wx-tab.active{color:var(--dsw-alias-accent,#07c160);border-bottom-color:var(--dsw-alias-accent,#07c160)}
.wx-content{flex:1;overflow:auto;padding:16px}
.wx-section{display:flex;flex-direction:column;gap:12px}
.wx-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wx-spacer{flex:1}
.wx-muted{color:var(--dsw-alias-fg-muted,#888)}
.wx-small{font-size:12px}
.wx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}
.wx-card{border:1px solid var(--dsw-alias-border,#333);border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px}
.wx-thumb{width:100%;height:96px;object-fit:cover;border-radius:4px;background:var(--dsw-alias-bg-soft,#222)}
.wx-card-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wx-card-actions{display:flex;gap:6px}
.wx-list{display:flex;flex-direction:column;gap:8px}
.wx-list-item{border:1px solid var(--dsw-alias-border,#333);border-radius:8px;padding:10px 12px;display:flex;flex-direction:column;align-items:stretch;gap:6px}
.wx-item-main{display:flex;flex-direction:column;gap:4px;min-width:0}
.wx-item-title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wx-item-actions{display:flex;gap:6px;flex:none;flex-wrap:wrap}
.wx-body-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.wx-seg{display:inline-flex;border:1px solid var(--dsw-alias-border,#444);border-radius:6px;overflow:hidden}
.wx-seg-btn{appearance:none;border:none;background:transparent;color:var(--dsw-alias-fg-muted,#999);padding:4px 12px;cursor:pointer;font-size:12px}
.wx-seg-btn.active{background:var(--dsw-alias-accent,#07c160);color:#fff}
.wx-preview{min-height:180px;max-height:360px;overflow:auto;padding:12px;border:1px solid var(--dsw-alias-border,#444);border-radius:6px;background:var(--dsw-alias-bg,#fff);color:var(--dsw-alias-fg,#222);line-height:1.6}
.wx-preview img{max-width:100%}
.wx-section{min-height:100%}
.wx-pager{display:flex;align-items:center;justify-content:center;gap:12px;padding:10px 8px;margin:8px -16px -16px;position:sticky;bottom:0;background:var(--dsw-alias-bg,#1e1e1e);border-top:1px solid var(--dsw-alias-border,#333);z-index:2}
.wx-btn{appearance:none;border:1px solid var(--dsw-alias-border,#444);background:var(--dsw-alias-bg-soft,#2a2a2a);color:inherit;border-radius:6px;padding:6px 10px;cursor:pointer;font-size:12px}
.wx-btn:hover:not(:disabled){border-color:var(--dsw-alias-accent,#07c160)}
.wx-btn:disabled{opacity:.45;cursor:not-allowed}
.wx-btn-primary{background:var(--dsw-alias-accent,#07c160);border-color:var(--dsw-alias-accent,#07c160);color:#fff}
.wx-btn-danger{color:#ff6b6b}
.wx-icon-btn{appearance:none;border:none;background:transparent;color:inherit;cursor:pointer;font-size:14px}
.wx-empty{padding:40px;text-align:center;color:var(--dsw-alias-fg-muted,#888)}
.wx-error{padding:8px 10px;border-radius:6px;background:rgba(255,80,80,.12);color:#ff8a8a}
.wx-msg{padding:8px 10px;border-radius:6px;background:rgba(7,193,96,.12);color:#5ddb96}
.wx-modal-backdrop{position:absolute;inset:0;background:rgba(0,0,0,.55);display:flex;align-items:flex-start;justify-content:center;z-index:1000;padding:16px;overflow:auto}
.wx-modal{position:relative;width:min(640px,100%);max-height:100%;overflow:auto;background:var(--dsw-alias-bg,#1e1e1e);border:1px solid var(--dsw-alias-border,#333);border-radius:10px}
.wx-modal-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border,#333)}
.wx-modal-body{padding:16px;display:flex;flex-direction:column;gap:12px}
.wx-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding-top:8px}
.wx-modal-wide{width:min(860px,100%)}
.wx-article-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--dsw-alias-border,#333);padding-bottom:8px}
.wx-article-tab{appearance:none;border:1px solid var(--dsw-alias-border,#444);background:transparent;color:var(--dsw-alias-fg-muted,#999);border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px;max-width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wx-article-tab.active{background:var(--dsw-alias-accent,#07c160);color:#fff;border-color:var(--dsw-alias-accent,#07c160)}
.wx-article-add{appearance:none;border:1px dashed var(--dsw-alias-border,#555);background:transparent;color:var(--dsw-alias-accent,#07c160);border-radius:6px;padding:5px 10px;cursor:pointer;font-size:12px}
.wx-article-editor{display:flex;flex-direction:column;gap:10px}
.wx-article-bar{display:flex;gap:6px;flex-wrap:wrap}
.wx-check-row{display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--dsw-alias-fg-muted,#aaa)}
.wx-check-row label{display:inline-flex;align-items:center;gap:4px;cursor:pointer}
.wx-rich{border:1px solid var(--dsw-alias-border,#444);border-radius:6px;overflow:hidden}
.wx-rich-toolbar{display:flex;gap:2px;flex-wrap:wrap;padding:4px;border-bottom:1px solid var(--dsw-alias-border,#444);background:var(--dsw-alias-bg-soft,#242424)}
.wx-rich-tool{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-fg,#ddd);min-width:28px;height:26px;padding:0 6px;border-radius:4px;cursor:pointer;font-size:12px}
.wx-rich-tool:hover{background:var(--dsw-alias-bg,#333);border-color:var(--dsw-alias-border,#555)}
.wx-rich-area{min-height:220px;max-height:420px;overflow:auto;padding:12px;outline:none;line-height:1.6;background:var(--dsw-alias-bg,#fff);color:var(--dsw-alias-fg,#222)}
.wx-rich-area img{max-width:100%}
.wx-rich-area blockquote{border-left:3px solid var(--dsw-alias-accent,#07c160);margin:8px 0;padding-left:12px;color:var(--dsw-alias-fg-muted,#888)}
.wx-cover-preview{max-width:180px;max-height:120px;object-fit:contain;border-radius:6px;margin-top:6px;border:1px solid var(--dsw-alias-border,#333)}
.wx-field{display:flex;flex-direction:column;gap:4px}
.wx-field-label{font-weight:600}
.wx-field-hint{font-size:11px;color:var(--dsw-alias-fg-muted,#888)}
.wx-field input,.wx-field textarea,.wx-field select,.wx-toolbar select{background:var(--dsw-alias-bg-soft,#2a2a2a);color:inherit;border:1px solid var(--dsw-alias-border,#444);border-radius:6px;padding:6px 8px;font:inherit}
.wx-status-card{display:flex;align-items:center;gap:8px;font-weight:600}
.wx-status-dot{width:9px;height:9px;border-radius:50%;background:#888}
.wx-status-dot.on{background:#07c160}
.wx-status-dot.off{background:#e0a800}
.wx-hint-box{border:1px solid var(--dsw-alias-border,#333);border-radius:8px;padding:10px 12px;color:var(--dsw-alias-fg-muted,#aaa);font-size:12px}
.wx-hint-box ul{margin:6px 0 0;padding-left:18px}
`;

		return {
			inject: ['slots'],
			apply(ctx) {
				const cleanups = [];
				cleanups.push(ctx.effect(() => {
					const el = document.createElement('style');
					el.id = 'wechat-panel-styles';
					el.textContent = STYLE;
					document.head.appendChild(el);
					return () => el.remove();
				}, 'wechat styles'));

				cleanups.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(
					{ name: 'sidebar.panellist', id: PANEL_ID, order: 25, label: '微信公众号' },
					WechatSidebarIcon,
				)));

				cleanups.push(ctx.slots.inject('main', () => ctx.slots.register(
					{ name: 'main', key: PANEL_ID },
					WechatPanel,
				)));

				return () => cleanups.forEach(fn => fn?.());
			},
		};
	},
});
