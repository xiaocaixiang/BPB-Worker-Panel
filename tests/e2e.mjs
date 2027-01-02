#!/usr/bin/env node
// End-to-end checks driven through the real worker entry point (default.fetch), with a mocked KV and
// mocked outbound network. Covers routing, login/session auth, settings saving, and every
// subscription / config download route the panel offers.
// Run: node tests/e2e.mjs
import { build } from 'esbuild';
import { gzipSync } from 'zlib';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join, dirname as pathDirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import pkg from '../package.json' with { type: 'json' };

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', '.xray-test', 'e2e');
const SP = 'secret';
const BASE = 'https://subtest.account.workers.dev';
const BASE_HOSTNAME = new URL(BASE).hostname;
const TLS_PORTS = [443, 8443, 2053, 2083, 2087, 2096];

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(OUT_DIR, { recursive: true });

const bundle = await build({
    entryPoints: [join(__dirname, 'harness-entry.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'esnext',
    write: false,
    logLevel: 'silent',
    alias: { 'cloudflare:sockets': join(__dirname, 'cf-sockets-stub.mjs') },
    define: { VERSION: JSON.stringify(pkg.version) },
    tsconfig: join(__dirname, '..', 'tsconfig.json')
});

const bundlePath = join(OUT_DIR, 'harness.mjs');
writeFileSync(bundlePath, bundle.outputFiles[0].text);
const { panelWorker } = await import(pathToFileURL(bundlePath).href);

const gz = (text) => Buffer.from(gzipSync(text)).toString('base64');
const EMBEDED = {
    accID: 'acc', accEmail: 'Owner@Example.com', apiToken: 'bogus-cf-token',
    vlUUID: '11111111-1111-4111-a111-111111111111',
    trPass: '22222222-2222-2222-2222-222222222222',
    securePath: SP,
    proxyIpMode: 'proxyip',
    proxyIPs: ['1.1.1.1'],
    prefixes: ['[2602:fc59:b0:64::]'],
    mainDomain: 'subtest.account.workers.dev',
    fallback: 'fallback.example.com',
    dohUrl: 'https://cloudflare-dns.com/dns-query'
};

globalThis.EMBEDED_SETTINGS = EMBEDED;
globalThis.SOURCE_CONTENT = gz('// stub');
globalThis.PANEL_HTML_CONTENT = gz('<html><body>PANEL PAGE OK</body></html>');
globalThis.LOGIN_HTML_CONTENT = gz('<html><body>LOGIN PAGE OK</body></html>');
globalThis.ERROR_HTML_CONTENT = gz('<html><body>ERROR PAGE OK :: __ERROR_MESSAGE__</body></html>');
globalThis.PROXY_IP_HTML_CONTENT = gz('<html><body>PROXY IP PAGE OK</body></html>');
globalThis.ICON_CONTENT = '';

let failDoH = false;
const outbound = [];
const fallbackRequests = [];
const apiPayloads = [];
globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    outbound.push(url.href);

    if (url.hostname === 'cloudflare-dns.com') {
        if (failDoH) throw new Error('mocked DoH outage');
        const type = url.searchParams.get('type');
        const name = url.searchParams.get('name');
        const Answer = type === 'A'
            ? [{ type: 1, data: '104.16.' + (name.length % 200) + '.1' }]
            : type === 'AAAA' ? [{ type: 28, data: '2606:4700:4700::1111' }] : undefined;

        return new Response(JSON.stringify({ Status: 0, AD: true, Name: name, Answer }), {
            status: 200,
            headers: { 'Content-Type': 'application/dns-json' }
        });
    }

    if (url.hostname === 'broken.example.org') {
        throw new Error('mocked fallback host is unreachable');
    }

    if (url.hostname === 'fallback.example.com') {

        fallbackRequests.push({
            href: url.href,
            // fetch(newRequest) is called with a single argument, so the headers live on the Request.
            headers: Object.fromEntries(new Headers(
                (input && typeof input === 'object' && input.headers)
                    ? input.headers
                    : (init && init.headers ? init.headers : {})
            ).entries())
        });
        if (url.pathname.startsWith('/__echo')) {
            const seen = fallbackRequests[fallbackRequests.length - 1].headers;
            const sentBody = input && typeof input === 'object' && input.body ? await input.text() : '';
            const isRedirect = url.pathname.includes('302');

            return new Response(JSON.stringify({
                url: url.href,
                method: (input && input.method) || (init && init.method) || 'GET',
                headers: seen,
                body: sentBody
            }), {
                status: isRedirect ? 302 : url.pathname.includes('403') ? 403 : 200,
                headers: {
                    'Content-Type': 'application/json',
                    ...(isRedirect ? { Location: 'https://fallback.example.com/moved' } : {})
                }
            });
        }

        return new Response('<html><body>fallback ok</body></html>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
    }

    if (url.hostname === 'api.cloudflare.com') {
        const body = init && init.body;
        let text = '';
        if (typeof body === 'string') {
            text = body;
        } else if (body && typeof body.entries === 'function') {
            for (const [key, value] of body.entries()) {
                if (typeof value === 'string') {
                    text += key + '=' + value + '\n';
                } else if (value && typeof value.text === 'function') {
                    text += key + '=' + await value.text() + '\n';
                }
            }
        }
        apiPayloads.push(text);

        return new Response(JSON.stringify({

            success: false,
            errors: [{ code: 10000, message: 'mocked Cloudflare API rejection' }]
        }), { status: 403, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.hostname === 'github.com' && url.pathname.includes('/releases/latest/download/worker.js')) {
        return new Response('// fork release stub' + String.fromCharCode(10) + 'export default { fetch: () => new Response("release") };', {
            status: 200,
            headers: { 'Content-Type': 'text/plain' }
        });
    }

    if (url.hostname === 'raw.githubusercontent.com') {
        return new Response(JSON.stringify({ version: pkg.version }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    if (url.hostname === 'ip-api.com') {
        return url.pathname.startsWith('/batch')
            ? new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } })
            : new Response(JSON.stringify({ status: 'fail', message: 'mocked' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (url.hostname === 'api.telegram.org') {
        return new Response(JSON.stringify({ ok: false, description: 'mocked Telegram failure' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    if (url.hostname === 'api.cloudflareclient.com') {
        return new Response(JSON.stringify({ result: {} }), {
            status: 400,
            headers: { 'Content-Type': 'application/json' }
        });
    }

    throw new Error('unexpected outbound call: ' + url.href);
};

const WARP_ACCOUNTS = [
    {
        privateKey: '4NyxMUme2zGv5r3QWI0hJBlNglm1J/thoCE55PK29G8=',
        publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=',
        warpIPv6: '2606:4700:110:8fd2:11f3:8e67:11d4:3704/128',
        reserved: 'N16D'
    },
    {
        privateKey: 'aPQwXZBOndL0km0Swo0ArDOoy3bjeZzTu+/d4YHxW04=',
        publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=',
        warpIPv6: '2606:4700:110:859d:1029:4dfa:bf63:ff08/128',
        reserved: 'SmWi'
    }
];

const store = new Map([['warpAccounts', JSON.stringify(WARP_ACCOUNTS)]]);
const env = {
    kv: {
        get: async (key, options) => {
            const raw = store.get(key);
            if (raw === undefined || raw === null) return null;
            return options && options.type === 'json' ? JSON.parse(raw) : raw;
        },
        put: async (key, value) => { store.set(key, String(value)); },
        delete: async (key) => { store.delete(key); }
    }
};

let cookie = '';
async function req(path, init) {
    const options = { ...(init ?? {}) };
    options.headers = { ...(init && init.headers ? init.headers : {}) };
    if (cookie) options.headers.Cookie = cookie;

    const response = await panelWorker.fetch(new Request(BASE + path, options), env);
if (process.env.E2E_VERBOSE) console.log('>>', (options.method ?? 'GET'), path, response.status);
    const body = await response.text();
    const setCookie = response.headers.get('Set-Cookie');
    if (setCookie && setCookie.startsWith('jwtToken=')) cookie = setCookie.split(';')[0];

    return {
        status: response.status,
        body,
        location: response.headers.get('Location'),
        contentType: response.headers.get('Content-Type'),
        json: () => {
            try {
                return JSON.parse(body);
            } catch {
                return { parseError: body.slice(0, 240) };
            }
        }
    };
}

const asJson = (payload) => ({ body: JSON.stringify(payload), headers: { 'Content-Type': 'application/json' } });


// The raw subscriptions are base64 for most clients, so normalize before checking lines.
function decodeLinks(text) {
    const trimmed = text.trim();
    if (trimmed.includes('://')) return trimmed.split('\n');
    try {
        const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
        return decoded.includes('://') ? decoded.trim().split('\n') : [];
    } catch {
        return [];
    }
}
let passed = 0;
const failures = [];
function expect(name, condition, detail) {
    if (condition) {
        passed++;
        return;
    }

    failures.push(name + (detail ? ' -- ' + detail : ''));
}

// ---------- anonymous behaviour ----------
const home = await req('/');
expect('root serves the fallback site', home.status === 200 && home.body.includes('fallback ok'), home.status + ' ' + home.body.slice(0, 60));
expect('fallback rewrites the hostname only', outbound.some(href => href.startsWith('https://fallback.example.com/')), outbound[0]);

const unknownPath = await req('/' + SP + '/nothing-here');
expect('unknown panel path falls back too', unknownPath.status === 200 && unknownPath.body.includes('fallback ok'), String(unknownPath.status));

const bootstrapPanel = await req('/' + SP + '/panel');
expect('panel is reachable before a password exists', bootstrapPanel.status === 200 && bootstrapPanel.body.includes('PANEL PAGE OK'), String(bootstrapPanel.status));

const subAnonymous = await req('/' + SP + '/sub/raw?app=xray');
expect('raw subscription is link-guarded, not session-guarded', subAnonymous.status === 200 && decodeLinks(subAnonymous.body).length > 0, String(subAnonymous.status));

const proxyIpAnonymous = await req('/' + SP + '/proxy-ip');
expect('proxy-ip page redirects to login when anonymous', proxyIpAnonymous.status === 302 && String(proxyIpAnonymous.location).endsWith('/' + SP + '/login'), proxyIpAnonymous.status + ' ' + proxyIpAnonymous.location);

const settingsAnonymous = await req('/' + SP + '/panel/settings');
expect('settings API requires a session', settingsAnonymous.status === 401, String(settingsAnonymous.status));

const saveAnonymous = await req('/' + SP + '/panel/update-settings', { method: 'PUT', ...asJson({ ports: [443] }) });
expect('settings cannot be written anonymously', saveAnonymous.status === 401, String(saveAnonymous.status));

// ---------- first run: the panel is claimed with a password, not with an account email ----------
const weakPassword = await req('/' + SP + '/panel/reset-password', { method: 'POST', ...asJson({ password: 'weak' }) });
expect('a weak first password is rejected', weakPassword.status === 400, String(weakPassword.status));

const firstPassword = await req('/' + SP + '/panel/reset-password', { method: 'POST', ...asJson({ password: 'Test-Pass-123' }) });
expect('first password can be set without any account email', firstPassword.status === 200 && firstPassword.json().success === true, firstPassword.status + ' ' + firstPassword.body.slice(0, 120));

const noSessionReset = await req('/' + SP + '/panel/reset-password', { method: 'POST', ...asJson({ username: 'attacker@example.com', password: 'Test-Pass-456' }) });
expect('password can not be changed without a session', noSessionReset.status === 401, String(noSessionReset.status));

const panelLocked = await req('/' + SP + '/panel');
expect('panel needs a session once a password exists', panelLocked.status === 302 && String(panelLocked.location).endsWith('/' + SP + '/login'), String(panelLocked.status));

const loginPage = await req('/' + SP + '/login');
expect('login page renders', loginPage.status === 200 && loginPage.body.includes('LOGIN PAGE OK'), String(loginPage.status));

const badLogin = await req('/' + SP + '/login/authenticate', { method: 'POST', ...asJson({ password: 'nope' }) });
expect('wrong credentials are rejected', badLogin.status === 401, String(badLogin.status));

const goodLogin = await req('/' + SP + '/login/authenticate', { method: 'POST', ...asJson({ password: 'Test-Pass-123' }) });
expect('the password alone issues a session cookie', goodLogin.status === 200 && cookie.startsWith('jwtToken='), goodLogin.status + ' ' + cookie.slice(0, 24));

const staleEmailLogin = await req('/' + SP + '/login/authenticate', { method: 'POST', ...asJson({ username: 'attacker@example.com', password: 'Test-Pass-123' }) });
expect('an account email left in the login body is ignored', staleEmailLogin.status === 200, String(staleEmailLogin.status));

const panelAuthed = await req('/' + SP + '/panel');
expect('panel renders with the session', panelAuthed.status === 200 && panelAuthed.body.includes('PANEL PAGE OK'), String(panelAuthed.status));

// ---------- settings round trip ----------
const settings = await req('/' + SP + '/panel/settings');
const settingsBody = settings.json();
expect('settings API answers the session', settings.status === 200 && settingsBody.success === true, String(settings.status));
expect('settings API reports the password is set', settingsBody.body?.isPassSet === true, JSON.stringify(settingsBody.body?.isPassSet));
expect('settings API returns the embedded NAT64 prefixes', JSON.stringify(settingsBody.body?.proxySettings?.prefixes) === JSON.stringify(['[2602:fc59:b0:64::]']), JSON.stringify(settingsBody.body?.proxySettings?.prefixes));
expect('settings API lists every subscription tab', Boolean(settingsBody.body?.subscriptions?.raw && settingsBody.body?.subscriptions?.['warp-pro']), Object.keys(settingsBody.body?.subscriptions ?? {}).join(','));

const dataset = settingsBody.body.proxySettings;
const saved = await req('/' + SP + '/panel/update-settings', {
    method: 'PUT',
    ...asJson({ ...dataset, prefixes: ['2602:fc59:11:64::', '64:ff9b::'], ports: [443, 8443], protocols: 'vless,trojan', fallback: 'alt.example.org' })
});
const savedBody = saved.json();
if (process.env.E2E_VERBOSE) console.log('SAVE RESPONSE:', saved.status, JSON.stringify(savedBody).slice(0, 900));
expect('settings save is accepted', saved.status === 200 && savedBody.success === true, saved.status + ' ' + saved.body.slice(0, 160));
expect('failed re-deploy is reported as a warning, not a failure', String(savedBody.message).includes('could not be applied to the deployment'), String(savedBody.message).slice(0, 140));
expect('the deployment attempt really reached the Cloudflare API', outbound.some(href => href.includes('api.cloudflare.com')), 'no api call recorded');

const kvDump = JSON.parse(store.get('proxySettings') ?? '{}');
expect('KV keeps the settings that live in KV even when the re-deploy fails',
    JSON.stringify(kvDump.ports) === JSON.stringify([443, 8443]) && JSON.stringify(kvDump.protocols) === JSON.stringify('vless,trojan'),
    JSON.stringify(kvDump.ports) + ' / ' + JSON.stringify(kvDump.protocols));
expect('the re-deploy really carries the new NAT64 prefixes into the deployed script',
    apiPayloads.some(payload => payload.includes('EMBEDED_SETTINGS') && payload.includes('[2602:fc59:11:64::]') && payload.includes('[64:ff9b::]')),
    'payload lengths: ' + apiPayloads.map(payload => payload.length).join(','));

const badSave = await req('/' + SP + '/panel/update-settings', { method: 'PUT', ...asJson({ ...dataset, prefixes: ['not-an-ipv6-prefix'] }) });
expect('invalid NAT64 prefix is rejected with a field error', badSave.status === 400 && JSON.stringify(badSave.body).includes('NAT64 Prefixes'), badSave.status + ' ' + badSave.body.slice(0, 140));

const brokenJson = await req('/' + SP + '/panel/update-settings', { method: 'PUT', body: '{ not json' });
expect('malformed body does not crash the worker', brokenJson.status === 500 && brokenJson.body.length > 0, String(brokenJson.status));

// ---------- every subscription route ----------
const subRoutes = [
    ['normal?app=xray', 'json-array'],
    ['normal?app=sing-box', 'json-object'],
    ['normal?app=clash', 'json-object'],
    ['fragment?app=xray', 'json-array'],
    ['fragment?app=sing-box', 'json-object'],
    ['raw?app=xray', 'links'],
    ['raw?app=sing-box', 'links'],
    ['warp?app=xray', 'json-array'],
    ['warp?app=sing-box', 'json-object'],
    ['warp?app=clash', 'json-object'],
    ['warp?app=wireguard', 'text'],
    ['warp-pro?app=xray', 'json-array'],
    ['warp-pro?app=xray-knocker', 'json-array'],
    ['warp-pro?app=clash', 'json-object'],
    ['warp-pro?app=amnezia', 'text'],
    ['share-settings', 'base64-json']
];

for (const [route, shape] of subRoutes) {
    const res = await req('/' + SP + '/sub/' + route);
    let ok = res.status === 200 && res.body.length > 0;
    let detail = String(res.status) + ' len=' + res.body.length;

    if (ok && shape === 'json-array') {
        try { ok = Array.isArray(JSON.parse(res.body)) && JSON.parse(res.body).length > 0; } catch { ok = false; }
    } else if (ok && shape === 'json-object') {
        try { ok = typeof JSON.parse(res.body) === 'object'; } catch { ok = false; }
    } else if (ok && shape === 'links') {
        const lines = decodeLinks(res.body);
        ok = lines.length > 0 && lines.every(line => /^(vless|trojan|ss|socks|http)s?:\/\//.test(line));
        detail = lines.length + ' links';
    } else if (ok && shape === 'base64-json') {
        try { ok = typeof JSON.parse(Buffer.from(res.body, 'base64').toString('utf8')) === 'object'; } catch { ok = false; }
    }

    expect('subscription ' + route, ok, detail);
}

const leaked = await req('/' + SP + '/sub/normal?app=nonsense');
expect('unknown app never falls through to share-settings', leaked.body.includes('fallback ok'), leaked.body.slice(0, 80));
expect('unknown app does not dump the panel settings', !leaked.body.includes('vlUUID') && !leaked.body.includes('trPass'), leaked.body.slice(0, 80));

const clashRaw = await req('/' + SP + '/sub/raw?app=clash');
expect('clash on the raw tab falls back instead of leaking another config', clashRaw.body.includes('fallback ok'), clashRaw.body.slice(0, 80));

const unknownTab = await req('/' + SP + '/sub/whatever?app=xray');
expect('unknown subscription tab falls back', unknownTab.body.includes('fallback ok'), unknownTab.body.slice(0, 80));

const xrayConfigs = JSON.parse((await req('/' + SP + '/sub/normal?app=xray')).body);
const flatOutbounds = xrayConfigs.flatMap(config => config.outbounds ?? [])
    .filter(outbound => ['vless', 'trojan'].includes(outbound.protocol));
expect('Xray configs never use the removed vnext form', !JSON.stringify(xrayConfigs).includes('vnext'), 'vnext found');
expect('Xray proxy outbounds are always TLS ports',
    flatOutbounds.length > 0 && flatOutbounds.every(o => TLS_PORTS.includes(o.settings?.port)), JSON.stringify([...new Set(flatOutbounds.map(o => o.settings?.port))]));
expect('Xray configs carry flat settings with an address',
    flatOutbounds.every(o => typeof o.settings?.address === 'string' && o.settings.address.length > 0), 'settings.address missing');

const singBoxConfig = JSON.parse((await req('/' + SP + '/sub/normal?app=sing-box')).body);
const sbProxies = (singBoxConfig.outbounds ?? []).filter(o => ['vless', 'trojan'].includes(o.type));
expect('sing-box outbounds keep a websocket transport',
    sbProxies.length > 0 && sbProxies.every(o => o.transport?.type === 'ws'), JSON.stringify(sbProxies.map(o => o.transport?.type)));

const clashConfig = JSON.parse((await req('/' + SP + '/sub/normal?app=clash')).body);
expect('clash config exposes proxies and rules',
    Array.isArray(clashConfig.proxies) && clashConfig.proxies.length > 0 && Array.isArray(clashConfig.rules) && clashConfig.rules.length > 0,
    String(clashConfig.proxies?.length) + ' proxies / ' + String(clashConfig.rules?.length) + ' rules');
const rawLinks = decodeLinks((await req('/' + SP + '/sub/raw?app=xray')).body);
expect('raw Xray links all request TLS', rawLinks.every(link => new URL(link).searchParams.get('security') === 'tls' || link.startsWith('ss://') || link.startsWith('socks')),
    rawLinks.find(link => new URL(link).searchParams.get('security') !== 'tls')?.slice(0, 120));

// ---------- other handlers ----------
const doh = await req('/' + SP + '/dns-query?name=example.com&type=A');
expect('DoH proxy answers', doh.status === 200 && doh.json().Status === 0, doh.status + ' ' + doh.body.slice(0, 80));

const ownLink = BASE + '/' + SP + '/sub/raw?app=xray';
const qr = await req('/' + SP + '/qrcode?data=' + encodeURIComponent(ownLink), { method: 'POST' });
const foreignQr = await req('/' + SP + '/qrcode?data=' + encodeURIComponent('https://evil.example.com/x'), { method: 'POST' });
expect('qrcode refuses a foreign origin', foreignQr.body.includes('fallback ok'), foreignQr.body.slice(0, 60));
expect('qrcode route renders', qr.status === 200 && qr.body.length > 0, String(qr.status));

const proxyIpAuthed = await req('/' + SP + '/proxy-ip');
expect('proxy-ip page renders with a session', proxyIpAuthed.status === 200 && proxyIpAuthed.body.includes('PROXY IP PAGE OK'), String(proxyIpAuthed.status));

const wsUnknown = await req('/', { headers: { Upgrade: 'websocket' } });
expect('websocket upgrade on an unknown path falls back', wsUnknown.status === 200 && wsUnknown.body.includes('fallback ok'), String(wsUnknown.status));

const wsTunnel = await req('/vl', { headers: { Upgrade: 'websocket' } });
expect('a failing websocket handshake is answered, not thrown', wsTunnel.status === 400 || wsTunnel.status === 200, wsTunnel.status + ' ' + wsTunnel.body.slice(0, 60));

// ---------- DoH outage resilience ----------
const mainHost = new URL(BASE).hostname;
failDoH = true;

const dohDown = await req('/' + SP + '/sub/normal?app=xray');
let dohDownOk = dohDown.status === 200;
let dohDownDetail = String(dohDown.status);
let keepsDomain = false;

try {
    const configs = JSON.parse(dohDown.body);
    const addrs = new Set(configs.flatMap(config => (config.outbounds ?? [])
        .filter(outbound => outbound.settings && outbound.settings.address)
        .map(outbound => outbound.settings.address)));
    keepsDomain = addrs.has(mainHost);
    dohDownOk = dohDownOk && configs.length > 0 && addrs.size > 0;
    dohDownDetail = configs.length + ' configs / ' + [...addrs].join(', ');
} catch {
    dohDownOk = false;
    dohDownDetail = dohDown.status + ' ' + dohDown.body.slice(0, 120);
}

expect('a DoH outage still generates configs instead of an error page', dohDownOk, dohDownDetail);
expect('the domain survives when DoH fails', keepsDomain, dohDownDetail);

const dohDownRaw = await req('/' + SP + '/sub/raw?app=xray');
const dohDownLinks = decodeLinks(dohDownRaw.body);
expect('raw links survive a DoH outage', dohDownRaw.status === 200 && dohDownLinks.length > 0,
    dohDownRaw.status + ' / ' + dohDownLinks.length + ' links');

const dohDownSb = await req('/' + SP + '/sub/normal?app=sing-box');
let sbSurvives = false;
try {
    sbSurvives = dohDownSb.status === 200 && typeof JSON.parse(dohDownSb.body) === 'object';
} catch {
    sbSurvives = false;
}
expect('sing-box survives a DoH outage', sbSurvives, dohDownSb.status + ' ' + dohDownSb.body.slice(0, 120));

const dohDownClash = await req('/' + SP + '/sub/normal?app=clash');
let clashSurvives = false;
try {
    clashSurvives = dohDownClash.status === 200 && Array.isArray(JSON.parse(dohDownClash.body).proxies);
} catch {
    clashSurvives = false;
}
expect('clash survives a DoH outage', clashSurvives, dohDownClash.status + ' ' + dohDownClash.body.slice(0, 120));
failDoH = false;

// ---------- every endpoint the panel front-end calls is routed and answered ----------
const frontEndEndpoints = [
    ['GET', '/' + SP + '/panel/usage', undefined],
    ['POST', '/' + SP + '/panel/update-warp', undefined],
    ['POST', '/' + SP + '/panel/reset-settings', undefined],
    ['POST', '/' + SP + '/panel/update-panel', undefined],
    ['POST', '/' + SP + '/panel/delete-panel', undefined],
    ['POST', '/' + SP + '/panel/my-ip', undefined],
    ['PUT', '/' + SP + '/telegram/setup', { telegramBotToken: '', telegramUserId: '' }],
    ['POST', '/' + SP + '/telegram/remove', undefined],
    ['GET', '/' + SP + '/proxy-ip/get', undefined],
    ['GET', '/' + SP + '/proxy-ip/test?target=1.2.3.4', undefined],
    ['GET', '/' + SP + '/dns-query?name=nxdomain.example.com&type=A', undefined]
];

for (const [method, path, payload] of frontEndEndpoints) {
    const res = await req(path, { method, ...(payload ? asJson(payload) : {}) });
    const routed = !res.body.includes('fallback ok') && !res.body.includes('PANEL PAGE OK');
    const answered = [200, 400, 401, 403, 405, 500].includes(res.status);

    expect(method + ' ' + path + ' is routed and answered',
        routed && answered,
        res.status + ' routed=' + routed + ' ' + res.body.slice(0, 90).replace(/\s+/g, ' '));
}

expect('the panel update really uploads the fork release script',
    apiPayloads.some(payload => payload.includes('fork release stub') && payload.includes('EMBEDED_SETTINGS')),
    'payloads: ' + apiPayloads.map(payload => payload.length).join(','));

// ---------- upgrade path: settings written by an older release are kept ----------
const beforeUpgrade = JSON.parse(store.get('proxySettings') ?? '{}');
const legacy = { ...beforeUpgrade, panelVersion: '5.1.1' };
delete legacy.blockAds;
delete legacy.customBypassRules;
store.set('proxySettings', JSON.stringify(legacy));

const afterUpgrade = await req('/' + SP + '/sub/normal?app=xray');
const merged = JSON.parse(store.get('proxySettings') ?? '{}');
expect('an upgrade keeps the settings that were already saved',
    afterUpgrade.status === 200 && merged.localDNS === legacy.localDNS && merged.remoteDNS === legacy.remoteDNS,
    afterUpgrade.status + ' ' + JSON.stringify(merged).slice(0, 120));
expect('an upgrade restamps the dataset with the running version',
    merged.panelVersion === pkg.version, String(merged.panelVersion));
expect('an upgrade fills in settings introduced after the old release',
    typeof merged.blockAds === 'boolean' && Array.isArray(merged.customBypassRules),
    JSON.stringify({ blockAds: merged.blockAds, customBypassRules: merged.customBypassRules }));

expect('the re-deploy really carries the new Fallback domain into the deployed script',
    apiPayloads.some(payload => payload.includes('EMBEDED_SETTINGS') && payload.includes('alt.example.org')),
    'payload lengths: ' + apiPayloads.map(payload => payload.length).join(','));

// ---------- fallback domain forwarding ----------
const authedFallback = await req('/some/unknown/path');
expect('an authenticated request still reaches the fallback site',
    authedFallback.status === 200 && authedFallback.body.includes('fallback ok'),
    authedFallback.status + ' ' + authedFallback.body.slice(0, 60));

const lastFallback = fallbackRequests[fallbackRequests.length - 1];
expect('the fallback request is rewritten to the fallback domain',
    !!lastFallback && lastFallback.href.startsWith('https://fallback.example.com/'),
    lastFallback ? lastFallback.href : 'none');
expect('the panel session cookie is never handed to the fallback domain',
    !!lastFallback && lastFallback.headers.cookie === undefined && lastFallback.headers.authorization === undefined,
    lastFallback ? JSON.stringify(Object.keys(lastFallback.headers)) : 'none');

// ---------- camouflage: the fallback site is served as if the worker was not there ----------
const parseEcho = (text) => { try { return JSON.parse(text); } catch { return {}; } };
const echoPath = await req('/__echo/some/path?q=1', {
    headers: { Referer: BASE + '/' + SP + '/panel', Origin: BASE }
});
const echoData = parseEcho(echoPath.body);
expect('the echo route is answered by the fallback mock',
    echoPath.contentType === 'application/json',
    echoPath.status + ' ct=' + echoPath.contentType + ' body=' + echoPath.body.slice(0, 200));
if (echoData.headers === undefined) echoData.headers = {};
expect('camouflage: the path and query are forwarded to the fallback site',
    String(echoData.url).startsWith('https://fallback.example.com/__echo/some/path') && String(echoData.url).includes('q=1'),
    String(echoData.url) + ' status=' + echoPath.status);
expect('camouflage: the fallback site never sees the worker host',
    !JSON.stringify(echoData).includes(BASE_HOSTNAME), JSON.stringify(echoData).slice(0, 220));
expect('camouflage: no Referer / Origin of the panel is forwarded',
    echoData.headers.referer === undefined && echoData.headers.origin === undefined,
    JSON.stringify(echoData.headers));
expect('camouflage: the fallback response body and content type are passed through',
    echoPath.status === 200 && echoPath.contentType === 'application/json' && echoData.url !== undefined,
    echoPath.status + ' ' + String(echoPath.contentType));

// Only the method is checked here: forwarding a streaming request body needs no duplex option in the
// Workers runtime, while Node undici refuses to build such a Request. The Workers side is exercised
// in the real runtime instead (wrangler dev probe).
const echoPost = await req('/__echo/form', { method: 'POST' });
const echoPostData = parseEcho(echoPost.body);
expect('camouflage: the request method is proxied through',
    echoPostData.method === 'POST',
    JSON.stringify({ method: echoPostData.method, url: echoPostData.url }));

const echoStatus = await req('/__echo/403');
expect('camouflage: a fallback status code is passed through unchanged',
    echoStatus.status === 403, String(echoStatus.status));

const echoRedirect = await req('/__echo/302');
expect('camouflage: a fallback redirect is passed through, not followed or swallowed',
    echoRedirect.status === 302 && echoRedirect.location === 'https://fallback.example.com/moved',
    echoRedirect.status + ' ' + String(echoRedirect.location));

const savedFallback = EMBEDED.fallback;
EMBEDED.fallback = 'broken.example.org';
const deadFallback = await req('/');
EMBEDED.fallback = savedFallback;
expect('an unreachable Fallback domain answers 404 instead of the error page',
    deadFallback.status === 404 && deadFallback.body === 'Not Found',
    deadFallback.status + ' len=' + deadFallback.body.length + ' ' + deadFallback.body.slice(0, 60).replace(/\s+/g, ' '));

const restoredFallback = await req('/');
expect('the working Fallback domain is used again afterwards',
    restoredFallback.status === 200 && restoredFallback.body.includes('fallback ok'),
    restoredFallback.status + ' ' + restoredFallback.body.slice(0, 60));

// ---------- Pages deployment path (env.CF_PAGES = 1) ----------
env.CF_PAGES = '1';
const pagesDataset = (await req('/' + SP + '/panel/settings')).json().body.proxySettings;
const pagesOutboundBefore = outbound.length;
const pagesSave = await req('/' + SP + '/panel/update-settings', {
    method: 'PUT',
    ...asJson({ ...pagesDataset, prefixes: ['[2a02:898:146:64::]'], fallback: 'pages-camo.example.org' })
});
const pagesCalls = outbound.slice(pagesOutboundBefore);
expect('a Pages deployment saves settings through the Pages API, not the Workers API',
    pagesSave.status === 200
    && pagesCalls.some(href => href.includes('/pages/projects/subtest/deployments'))
    && !pagesCalls.some(href => href.includes('/workers/scripts/')),
    pagesSave.status + ' ' + JSON.stringify(pagesCalls).slice(0, 200));
expect('the Pages upload is a production branch upload carrying the new NAT64 prefix',
    apiPayloads.some(payload => payload.includes('branch=main')
        && payload.includes('EMBEDED_SETTINGS')
        && payload.includes('[2a02:898:146:64::]')
        && payload.includes('pages-camo.example.org')),
    'payload lengths: ' + apiPayloads.map(payload => payload.length).join(','));

const pagesUpdate = await req('/' + SP + '/panel/update-panel', { method: 'POST' });
expect('the panel self update also redeploys the Pages project',
    pagesUpdate.body.includes('fallback ok') === false && pagesUpdate.status !== 404,
    pagesUpdate.status + ' ' + pagesUpdate.body.slice(0, 120));
delete env.CF_PAGES;

const logout = await req('/' + SP + '/panel/logout');
expect('logout clears the session', logout.status === 200 && String(logout.location ?? '').length === 0, String(logout.status));

const afterLogout = await req('/' + SP + '/panel/settings');
expect('session really stops working after logout', afterLogout.status === 401, String(afterLogout.status));

// ---------- the shipped front-end copy ----------
// The pages ship inside the worker as gzip constants, so their sources are read straight from disk.
const asset = (rel) => readFileSync(join(__dirname, '..', 'src', 'assets', rel), 'utf8');
const loginHtml = asset('login/index.html');
expect('the login page is chinese and only asks for the password',
    loginHtml.includes('lang="zh-CN"') && loginHtml.includes('面板密码') && !loginHtml.includes('Cloudflare Email'),
    loginHtml.slice(0, 80));
expect('the login script posts the password only', !asset('login/script.js').includes('username'), asset('login/script.js').slice(0, 80));
const panelHtml = asset('panel/index.html');
expect('the panel page is chinese and no longer collects an account email',
    panelHtml.includes('lang="zh-CN"') && panelHtml.includes('代理设置') && !panelHtml.includes('usernameContainer'),
    panelHtml.slice(0, 80));
const panelScript = asset('panel/script.js');
expect('the first-run password form posts the password only',
    panelScript.includes('设置密码') && !panelScript.includes('username'),
    panelScript.slice(0, 80));
expect('the error and proxy-ip pages are chinese too',
    asset('error/index.html').includes('出错了') && asset('proxy-ip/index.html').includes('lang="zh-CN"'),
    asset('error/index.html').slice(0, 80));
const settingsSource = readFileSync(join(__dirname, '..', 'src', 'settings', 'settings.ts'), 'utf8');
expect('the subscription tabs carry chinese labels',
    settingsSource.includes("label: '普通配置'") && settingsSource.includes("label: 'Raw 原始配置'"),
    settingsSource.slice(0, 80));

console.log('');
console.log(passed + ' checks passed, ' + failures.length + ' failed');
for (const failure of failures) console.log('FAIL ' + failure);
process.exit(failures.length ? 1 : 0);
