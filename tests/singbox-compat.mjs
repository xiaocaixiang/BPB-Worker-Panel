#!/usr/bin/env node
// Generates every sing-box config the panel offers and validates each one with a real sing-box binary:
//   SINGBOX_BIN=./sing-box node tests/singbox-compat.mjs
// Dev-only regression test; nothing here ships inside the worker.
import { build } from 'esbuild';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join, dirname as pathDirname } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import pkg from '../package.json' with { type: 'json' };

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', '.xray-test', 'singbox');
const SINGBOX_BIN = process.env.SINGBOX_BIN;
const WRITE_ONLY = process.argv.includes('--write-only');

if (!SINGBOX_BIN && !WRITE_ONLY) {
    console.error('Set SINGBOX_BIN to a sing-box executable, e.g. SINGBOX_BIN=/path/to/sing-box node tests/singbox-compat.mjs');
    process.exit(2);
}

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
const { init, setSettings, getSettings, extractProxyParams, extractUpstreamParams, getSbCustomConfig, getSbWarpConfig } =
    await import(pathToFileURL(bundlePath).href);

globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.hostname === 'cloudflare-dns.com') {
        const type = u.searchParams.get('type');
        const name = u.searchParams.get('name');
        const Answer = type === 'A'
            ? [{ type: 1, data: `104.16.${name.length % 200}.1` }]
            : type === 'AAAA' ? [{ type: 28, data: '2606:4700:4700::1111' }] : undefined;
        return { json: async () => ({ Status: 0, Name: name, Answer }) };
    }
    throw new Error('unexpected network call during test: ' + u.href);
};

const EMBEDED = {
    accID: 'acc', accEmail: 'a@b.com', apiToken: 'token',
    vlUUID: '11111111-1111-1111-1111-111111111111',
    trPass: '22222222-2222-2222-2222-222222222222',
    securePath: 'secret',
    proxyIpMode: 'proxyip',
    proxyIPs: ['1.1.1.1', 'one.one.one.one:443'],
    prefixes: ['[2602:fc59:b0:64::]'],
    mainDomain: 'subtest.account.workers.dev',
    fallback: 'https://www.loverssex.com',
    dohUrl: 'https://cloudflare-dns.com/dns-query'
};
globalThis.EMBEDED_SETTINGS = EMBEDED;
globalThis.SOURCE_CONTENT = '';
globalThis.PANEL_HTML_CONTENT = '';
globalThis.LOGIN_HTML_CONTENT = '';
globalThis.ERROR_HTML_CONTENT = '';
globalThis.PROXY_IP_HTML_CONTENT = '';
globalThis.ICON_CONTENT = '';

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

const mockEnv = (kvSettings) => ({
    kv: {
        get: async (key) => {
            if (key === 'proxySettings') return kvSettings;
            if (key === 'warpAccounts') return WARP_ACCOUNTS;
            return null;
        },
        put: async () => { }
    }
});

let DEFAULT_SETTINGS;

async function boot(overrides = {}) {
    const request = new Request(`https://${EMBEDED.mainDomain}/${EMBEDED.securePath}/panel`);
    init(request, {});
    const settings = { ...(DEFAULT_SETTINGS ?? getSettings()), ...overrides };
    if (settings.chainProxy) settings.chainProxyParams = extractProxyParams(settings.chainProxy);
    if (settings.upstreamProxy) settings.upstreamParams = extractUpstreamParams(settings.upstreamProxy);
    await setSettings(mockEnv(settings));
}

await boot();
DEFAULT_SETTINGS = { ...getSettings() };

const realityChain = 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?security=reality' +
    '&sni=chain.example.com&fp=chrome&pbk=bmXOC%2BF1FxEMF9dyiK2H5%2F1SUtzH0JuVo51h2wPfgyo%3D&sid=1a2b3c4d' +
    '&spx=%2F&type=tcp&encryption=none';
const wsChain = 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=ws&security=tls' +
    '&sni=chain.example.com&host=chain.example.com&path=%2Fvl&encryption=none';
const trChain = 'trojan://password@chain.example.com:443?type=ws&security=tls&sni=chain.example.com' +
    '&host=chain.example.com&path=%2Ftr';
const ssChain = `ss://${Buffer.from('chacha20-ietf-poly1305:secret').toString('base64')}@chain.example.com:443` +
    '?type=ws&security=tls&sni=chain.example.com&path=%2Fss';
const socksChain = `socks://${Buffer.from('user:pass').toString('base64')}@chain.example.com:1080`;
const httpChain = `http://${Buffer.from('user:pass').toString('base64')}@chain.example.com:8080`;
const vmessChain = () => `vmess://${Buffer.from(JSON.stringify({
    v: '2', ps: 'chain', add: 'chain.example.com', port: '443',
    id: '33333333-3333-3333-3333-333333333333', aid: '0', scy: 'auto',
    net: 'ws', type: 'none', host: 'chain.example.com', path: '/vmess', tls: 'tls', sni: 'chain.example.com'
})).toString('base64')}`;

const xhttpChain = 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=xhttp&mode=stream-one'
    + '&security=tls&sni=chain.example.com&host=chain.example.com&path=%2Fxb&encryption=none&extra=%7B%22maxConcurrency%22%3A8%7D';
const scenarios = [
    { name: 'normal', build: () => getSbCustomConfig(false) },
    { name: 'fragment', build: () => getSbCustomConfig(true) },
    { name: 'chain-vless-reality', build: () => getSbCustomConfig(false), settings: { chainProxy: realityChain } },
    { name: 'chain-vless-ws', build: () => getSbCustomConfig(false), settings: { chainProxy: wsChain } },
    { name: 'chain-vless-xhttp', build: () => getSbCustomConfig(false), settings: { chainProxy: xhttpChain }, maxChains: 0 },
    { name: 'chain-vmess', build: () => getSbCustomConfig(false), settings: { chainProxy: vmessChain() } },
    { name: 'chain-trojan', build: () => getSbCustomConfig(false), settings: { chainProxy: trChain } },
    { name: 'chain-ss', build: () => getSbCustomConfig(false), settings: { chainProxy: ssChain } },
    { name: 'chain-socks', build: () => getSbCustomConfig(false), settings: { chainProxy: socksChain } },
    { name: 'chain-http', build: () => getSbCustomConfig(false), settings: { chainProxy: httpChain } },
    {
        name: 'kitchen-sink',
        build: () => getSbCustomConfig(false),
        settings: {
            protocols: 'vless,trojan',
            ports: [443, 2053, 80],
            cleanIPs: ['1.1.1.1', 'www.speedtest.net'],
            fakeDNS: true, enableIPv6: true, enableTFO: true, enableECH: true, echServerName: 'cloudflare.com',
            customCdnAddrs: ['1.2.3.4'], customCdnHost: 'cdn.example.com', customCdnSni: 'cdn.example.com',
            upstreamProxy: 'upstream.example.com:8443',
            blockAds: true, blockPorn: true, blockMalware: true, blockPhishing: true, blockCryptominers: true,
            bypassIran: true, bypassChina: true, bypassRussia: true, bypassOpenAi: true, bypassGoogleAi: true,
            bypassMicrosoft: true, bypassOracle: true, bypassDocker: true, bypassAdobe: true,
            bypassEpicGames: true, bypassIntel: true, bypassAmd: true, bypassNvidia: true,
            bypassAsus: true, bypassHp: true, bypassLenovo: true,
            blockUDP443: true,
            customBypassRules: ['example.org', '8.8.8.8'],
            customBlockRules: ['ads.example.com']
        }
    },
    { name: 'warp', build: () => getSbWarpConfig() }
];

const results = [];

for (const scenario of scenarios) {
    let config;
    try {
        await boot(scenario.settings ?? {});
        config = await (await scenario.build()).json();
    } catch (error) {
        results.push({ scenario: scenario.name, ok: false, message: String(error?.stack ?? error).split('\n').slice(0, 4).join('\n') });
        continue;
    }

    const outbounds = config.outbound?.outbounds ?? config.outbounds ?? [];
    const chainMark = String.fromCodePoint(0x1F517);
    const chainTags = outbounds.filter(o => String(o.tag ?? o.name ?? '').includes(chainMark)).length;
    let chainError = '';

    if (scenario.maxChains !== undefined && chainTags > scenario.maxChains) {
        chainError = 'expected at most ' + scenario.maxChains + ' chained outbounds, got ' + chainTags;
    } else if (scenario.settings?.chainProxy && scenario.maxChains === undefined && chainTags === 0) {
        chainError = 'the chain proxy produced no chained outbounds';
    }

    const file = join(OUT_DIR, `${scenario.name}.json`);
    writeFileSync(file, JSON.stringify(config, null, 2));
    if (WRITE_ONLY) {
        results.push({ scenario: scenario.name, outbounds: outbounds.length, ok: !chainError, message: chainError });
        continue;
    }
    const run = spawnSync(SINGBOX_BIN, ['check', '-c', file], { encoding: 'utf8' });
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim();
    results.push({
        scenario: scenario.name,
        outbounds: outbounds.length,
        ok: run.status === 0 && !chainError,
        message: chainError || output
    });
}

console.log('');
for (const r of results) {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.scenario}${r.outbounds !== undefined ? ` (${r.outbounds} outbounds)` : ''}`);
    if (!r.ok) console.log(r.message.split('\n').map(l => '     ' + l).join('\n'));
}

const failed = results.filter(r => !r.ok);

// In CI the log itself is not public, so surface every failure as a check annotation.
if (process.env.GITHUB_ACTIONS === 'true') {
    for (const r of failed) {
        const line = (r.message || '').split('\n').find(l => l.trim()) ?? 'no output';
        console.log(`::error::[${r.scenario}] ${line.replace(/\r/g, '').slice(0, 500)}`);
    }

    console.log(`::notice::${results.length - failed.length}/${results.length} sing-box configs accepted`);
}

console.log(`\nChecked ${results.length} sing-box configs with sing-box.`);
console.log(`${failed.length} failed / ${results.length} checked`);
process.exit(failed.length ? 1 : 0);
