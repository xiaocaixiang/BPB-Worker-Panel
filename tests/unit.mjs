#!/usr/bin/env node
// Unit checks for the settings/protocol parsing helpers that the panel depends on.
// Run: node tests/unit.mjs
import { build } from 'esbuild';
import { mkdirSync, writeFileSync, rmSync } from 'fs';
import { gzipSync } from 'zlib';
import { join, dirname as pathDirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import pkg from '../package.json' with { type: 'json' };

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', '.xray-test');
mkdirSync(OUT_DIR, { recursive: true });

const bundle = await build({
    entryPoints: [join(__dirname, 'harness-entry.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'esnext', write: false,
    logLevel: 'silent',
    alias: { 'cloudflare:sockets': join(__dirname, 'cf-sockets-stub.mjs') },
    define: { VERSION: JSON.stringify(pkg.version) },
    tsconfig: join(__dirname, '..', 'tsconfig.json')
});

const bundlePath = join(OUT_DIR, 'harness-unit.mjs');
writeFileSync(bundlePath, bundle.outputFiles[0].text);
const mod = await import(pathToFileURL(bundlePath).href);
const {
    init, setSettings, getSettings, validateSettings, extractProxyParams,
    normalizeNAT64Prefix, convertIPv4ToNAT64IPv6, toRealityKey, getURLConfigs, getXrCustomConfigs,
    getDefaultNAT64Prefixes, getClNormalConfig, getClWarpConfig, getSbCustomConfig, renderError
} = mod;

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    const Answer = u.searchParams.get('type') === 'A'
        ? [{ type: 1, data: '104.16.1.1' }]
        : [{ type: 28, data: '2606:4700:4700::1111' }];
    return { json: async () => ({ Status: 0, Answer }) };
};

globalThis.EMBEDED_SETTINGS = {
    accID: 'acc', accEmail: 'a@b.com', apiToken: 'token',
    vlUUID: '11111111-1111-4111-a111-111111111111',
    trPass: '22222222-2222-2222-2222-222222222222',
    securePath: 'secret', proxyIpMode: 'prefix',
    proxyIPs: [], prefixes: ['64:ff9b::/96'],
    mainDomain: 'subtest.account.workers.dev', fallback: '', dohUrl: ''
};

init(new Request('https://subtest.account.workers.dev/secret/panel'), {});
const WARP_ACCOUNTS = [
    { privateKey: '4NyxMUme2zGv5r3QWI0hJBlNglm1J/thoCE55PK29G8=', publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', warpIPv6: '2606:4700:110:8fd2:11f3:8e67:11d4:3704/128', reserved: 'N16D' },
    { privateKey: 'aPQwXZBOndL0km0Swo0ArDOoy3bjeZzTu+/d4YHxW04=', publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', warpIPv6: '2606:4700:110:859d:1029:4dfa:bf63:ff08/128', reserved: 'SmWi' }
];
const WARP = { get: async (key) => key === 'warpAccounts' ? WARP_ACCOUNTS : null, put: async () => { } };
const UNUSED = { get: async (key) => key === 'warpAccounts' ? [
    { privateKey: '4NyxMUme2zGv5r3QWI0hJBlNglm1J/thoCE55PK29G8=', publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', warpIPv6: '2606:4700:110:8fd2:11f3:8e67:11d4:3704/128', reserved: 'N16D' },
    { privateKey: 'aPQwXZBOndL0km0Swo0ArDOoy3bjeZzTu+/d4YHxW04=', publicKey: 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=', warpIPv6: '2606:4700:110:859d:1029:4dfa:bf63:ff08/128', reserved: 'SmWi' }
] : null, put: async () => { } };
await setSettings({ kv: WARP });
const DEFAULTS = { ...getSettings() };

let failures = 0;
let checks = 0;

function check(name, actual, expected) {
    checks++;
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    if (!same) {
        failures++;
        console.log(`FAIL ${name}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
    }
}

// ---------- NAT64 prefixes ----------
check('prefix bracketed', normalizeNAT64Prefix('[2a02:898:146:64::]'), '[2a02:898:146:64::]');
check('prefix bare', normalizeNAT64Prefix('2a02:898:146:64::'), '[2a02:898:146:64::]');
check('prefix cidr96', normalizeNAT64Prefix('64:ff9b::/96'), '[64:ff9b::]');
check('prefix uppercase+spaces', normalizeNAT64Prefix('  2A02:0898:0146:0064::  '), '[2a02:898:146:64::]');
check('prefix /48 rejected', normalizeNAT64Prefix('2a02:898::/48'), undefined);
check('prefix with host bits rejected', normalizeNAT64Prefix('2a02:898:146:64:0:0:1:2'), undefined);
check('prefix garbage rejected', normalizeNAT64Prefix('not-a-prefix'), undefined);
check('prefix empty', normalizeNAT64Prefix(''), undefined);

check('default prefixes are the two USA ones', getDefaultNAT64Prefixes(), ['[2602:fc59:b0:64::]', '[2602:fc59:11:64::]']);
check('default prefixes are already normalized', getDefaultNAT64Prefixes().every(p => normalizeNAT64Prefix(p) === p), true);

check('nat64 convert bracketed', convertIPv4ToNAT64IPv6('104.16.1.2', '[2a02:898:146:64::]'), '[2a02:898:146:64::6810:0102]');
check('nat64 convert bare', convertIPv4ToNAT64IPv6('104.16.1.2', '2a02:898:146:64::'), '[2a02:898:146:64::6810:0102]');
check('nat64 convert cidr', convertIPv4ToNAT64IPv6('1.1.1.1', '64:ff9b::/96'), '[64:ff9b::0101:0101]');
check('nat64 convert bad ipv4', convertIPv4ToNAT64IPv6('1.1.1.256', '64:ff9b::'), undefined);
check('nat64 convert domain', convertIPv4ToNAT64IPv6('example.com', '64:ff9b::'), undefined);
check('nat64 convert bad prefix', convertIPv4ToNAT64IPv6('1.1.1.1', 'garbage'), undefined);

// ---------- REALITY public key ----------
check('reality key from classic base64', toRealityKey('bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo='), 'bmXOC-F1FxEMF9dyiK2H5_1SUtzH0JuVo51h2wPfgyo');
check('reality key already url safe', toRealityKey('RSa6n5MsGz4Yxh7dH7b9F43--svLZ8U_TBB47aU7Y3E'), 'RSa6n5MsGz4Yxh7dH7b9F43--svLZ8U_TBB47aU7Y3E');
check('reality key trims spaces', toRealityKey('  AbC='), 'AbC');

// ---------- chain proxy parsing ----------
const b64 = (s) => Buffer.from(s).toString('base64');
const ss = extractProxyParams(`ss://${b64('chacha20-ietf-poly1305:s3cret=')}@chain.example.com:443?type=ws&security=tls`);
check('ss method', ss.method, 'chacha20-ietf-poly1305');
check('ss password keeps padding', ss.password, 's3cret=');
check('ss type', ss.type, 'ws');

const socks = extractProxyParams(`socks://${b64('user:pa ss=')}@chain.example.com:1080`);
check('socks user', socks.user, 'user');
check('socks pass', socks.pass, 'pa ss=');

const socksPlain = extractProxyParams('socks5://user:pass@chain.example.com:1080');
check('socks plain user', socksPlain.user, 'user');
check('socks plain pass', socksPlain.pass, 'pass');

const vmessPayload = b64(JSON.stringify({
    v: '2', add: 'Chain.Example.COM', port: '443', id: '33333333-3333-3333-3333-333333333333',
    net: 'ws', type: 'none', host: 'h.example.com', path: '/vm', tls: 'tls', sni: 's.example.com'
}));
const vmess = extractProxyParams(`vmess://${vmessPayload}`);
check('vmess uuid', vmess.uuid, '33333333-3333-3333-3333-333333333333');
check('vmess server', vmess.server, 'Chain.Example.COM');
check('vmess security', vmess.security, 'tls');

const vless = extractProxyParams('vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=ws&host=h&sni=s&path=%2Fvl%2Fxyz&encryption=none&flow=xtls-rprx-vision');
check('vless path decoded', vless.path, '/vl/xyz');
check('vless uuid', vless.uuid, '44444444-4444-4444-4444-444444444444');

// ---------- Raw subscription ports per core ----------
const rawLinks = async (app) => {
    init(new Request(`https://subtest.account.workers.dev/secret/sub/raw?app=${app}`), {});
    await setSettings({
        kv: {
            get: async (key) => key === 'warpAccounts' ? WARP_ACCOUNTS : { ...DEFAULTS, ports: [443, 80, 8443] },
            put: async () => { }
        }
    });
    const res = await getURLConfigs();
    const text = Buffer.from(await res.text(), 'base64').toString('utf8');
    return text.split('\n').filter(line => /^(vless|trojan):\/\//.test(line));
};

const xrayLinks = await rawLinks('xray');
const singBoxLinks = await rawLinks('sing-box');
check('xray raw links exist', xrayLinks.length > 0, true);
check('xray raw links are always encrypted', xrayLinks.every(link => new URL(link).searchParams.get('security') === 'tls'), true);
check('xray raw links skip non TLS ports', xrayLinks.every(link => new URL(link).port !== '80'), true);
check('xray raw links keep TLS ports', xrayLinks.every(link => ['443', '8443'].includes(new URL(link).port)), true);
check('sing-box raw links still use http ports', singBoxLinks.some(link => new URL(link).port === '80'), true);
check('sing-box raw links mark plaintext transport', singBoxLinks.some(link => new URL(link).searchParams.get('security') === 'none'), true);

// ---------- Degenerate settings: no TLS port selected at all ----------
const rawLinksWithPorts = async (app, ports) => {
    init(new Request(`https://subtest.account.workers.dev/secret/sub/raw?app=${app}`), {});
    await setSettings({
        kv: {
            get: async (key) => key === 'warpAccounts' ? WARP_ACCOUNTS : { ...DEFAULTS, ports },
            put: async () => { }
        }
    });

    const res = await getURLConfigs();
    const text = Buffer.from(await res.text(), 'base64').toString('utf8');
    return text.split('\n').filter(line => /^(vless|trojan):\/\//.test(line));
};

const TLS_PORTS = [443, 8443, 2053, 2083, 2087, 2096];
const fallbackLinks = await rawLinksWithPorts('xray', [80, 8080]);
check('xray raw subscription is never empty', fallbackLinks.length > 0, true);
check('xray raw subscription falls back to TLS ports',
    fallbackLinks.every(link => TLS_PORTS.includes(Number(new URL(link).port))), true);

init(new Request('https://subtest.account.workers.dev/secret/sub/normal?app=xray'), {});
await setSettings({
    kv: {
        get: async (key) => key === 'warpAccounts' ? WARP_ACCOUNTS : { ...DEFAULTS, ports: [80] },
        put: async () => { }
    }
});

const jsonConfigs = JSON.parse(await (await getXrCustomConfigs(false)).text());
const proxyOutbounds = jsonConfigs
    .flatMap(config => config.outbounds ?? [])
    .filter(outbound => ['vless', 'trojan'].includes(outbound.protocol));
check('xray config download is never empty', jsonConfigs.length > 0, true);
check('xray configs never use a plaintext port',
    proxyOutbounds.every(outbound => TLS_PORTS.includes(outbound.settings?.port)), true);
check('sing-box keeps its wider port list',
    (await rawLinksWithPorts('sing-box', [80, 8080])).some(link => new URL(link).port === '80'), true);

// ---------- validators ----------
// The port tests above changed the current settings, so validate against the captured defaults.
const base = { ...DEFAULTS };
const prefixError = validateSettings({ ...base, prefixes: ['64:ff9b::/96', '2a02:898:146:64::', '[2a02:898:146:64::]'] });
check('valid prefixes accepted', prefixError, null);

const badPrefix = validateSettings({ ...base, prefixes: ['2a02:898:146:64::/48', 'hello'] });
check('invalid prefixes reported', badPrefix?.[0]?.field, 'NAT64 Prefixes');

const missingLists = validateSettings({
    ...base, cleanIPs: undefined, proxyIPs: undefined, prefixes: undefined,
    warpEndpoints: undefined, customSubs: undefined, xrayUdpNoises: undefined,
    customCdnAddrs: undefined, ports: undefined, securePath: undefined, trPass: undefined
});
check('missing lists do not crash', missingLists?.some(e => e.field === 'Settings'), false);

const brokenChain = validateSettings({ ...base, chainProxy: 'vless://uuid-not-valid@@bad host' });
check('broken chain reported', Array.isArray(brokenChain), true);

const vmessChain = validateSettings({ ...base, chainProxy: `vmess://${vmessPayload}` });
check('vmess chain accepted', vmessChain, null);

// ---------- core specific keys and transports ----------
const warpAccountsKey = 'warpAccounts';
const chainMark = String.fromCodePoint(0x1F517);
const urlSafeKey = 'bmXOC-F1FxEMF9dyiK2H5_1SUtzH0JuVo51h2wPfgyo';
const standardKey = 'bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=';
const realityLink = 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?security=reality' +
    '&sni=chain.example.com&fp=chrome&pbk=bmXOC%2BF1FxEMF9dyiK2H5%2F1SUtzH0JuVo51h2wPfgyo%3D&sid=1a2b3c4d' +
    '&spx=%2F&type=tcp&encryption=none';
const xhttpLink = 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=xhttp&mode=stream-one' +
    '&security=tls&sni=chain.example.com&host=chain.example.com&path=%2Fxb&encryption=none';

const withChain = async (link) => setSettings({
    kv: {
        get: async (key) => key === warpAccountsKey
            ? WARP_ACCOUNTS
            : { ...DEFAULTS, chainProxy: link, chainProxyParams: extractProxyParams(link) },
        put: async () => { }
    }
});

await withChain(realityLink);
const clashReality = JSON.parse(await (await getClNormalConfig()).text());
const realityProxies = clashReality['proxies'].filter(proxy => proxy['reality-opts']);
check('clash emits reality chain proxies', realityProxies.length > 0, true);
check('clash REALITY key is url safe without padding',
    realityProxies.every(proxy => proxy['reality-opts']['public-key'] === urlSafeKey), true);

await withChain(xhttpLink);
const singBox = JSON.parse(await (await getSbCustomConfig(false)).text());
check('sing-box drops chains it cannot carry (xHTTP)',
    singBox.outbounds.filter(o => String(o.tag ?? '').includes(chainMark)).length, 0);
check('sing-box keeps the direct proxies of that config',
    singBox.outbounds.filter(o => ['vless', 'trojan'].includes(o.type)).length > 0, true);

const clashWarp = JSON.parse(await (await getClWarpConfig(false)).text());
const peerKeys = clashWarp['proxies'].filter(p => p.type === 'wireguard').map(p => p['public-key']);
check('clash WireGuard peer keys stay standard Base64',
    peerKeys.length > 0 && peerKeys.every(key => key === standardKey), true);

// ---------- error page rendering ----------
// An error message may contain "$&", "$'" or "$`". Used as a string, String.replace expands
// those into the matched text, which silently rewrites the message the owner is shown.
globalThis.ERROR_HTML_CONTENT = Buffer.from(gzipSync('<b>__ERROR_MESSAGE__</b><img src="__ICON__">')).toString('base64');
globalThis.ICON_CONTENT = 'ZmFrZS1pY29u';
const errorBody = await (await renderError(new Error("broken $& $' $` config"))).text();
check('the error page keeps dollar patterns verbatim', errorBody.includes("broken $& $' $` config"), true);
check('the error page still substitutes the icon', errorBody.includes('ZmFrZS1pY29u') && !errorBody.includes('__ICON__'), true);

console.log(`\n${checks - failures}/${checks} checks passed`);
process.exit(failures ? 1 : 0);
