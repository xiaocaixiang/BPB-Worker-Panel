#!/usr/bin/env node
// Generates real Xray configs with the panel source and validates every one of them
// against a real Xray binary:  XRAY_BIN=./xray node tests/xray-compat.mjs
// This is a dev-only regression test; nothing here ships inside the worker.
import { build } from 'esbuild';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'fs';
import { join, dirname as pathDirname } from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import pkg from '../package.json' with { type: 'json' };

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', '.xray-test');
const XRAY_BIN = process.env.XRAY_BIN;
if (!XRAY_BIN) {
    console.error('Set XRAY_BIN to an xray executable, e.g. XRAY_BIN=/path/to/xray node tests/xray-compat.mjs');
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
const { init, setSettings, getSettings, getXrCustomConfigs, getXrWarpConfigs, extractProxyParams, extractUpstreamParams } = await import(pathToFileURL(bundlePath).href);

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
    prefixes: ['[2a02:898:146:64::]'],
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
        get: async (key, opts) => {
            if (key === 'proxySettings') return kvSettings;
            if (key === 'warpAccounts') return WARP_ACCOUNTS;
            return null;
        },
        put: async () => { }
    }
});

let DEFAULT_SETTINGS;
await boot();
DEFAULT_SETTINGS = { ...getSettings() };

async function boot(overrides = {}) {
    const request = new Request(`https://${EMBEDED.mainDomain}/${EMBEDED.securePath}/panel`);
    init(request, {});
    // Every scenario starts from the pristine defaults, otherwise overrides leak between them.
    const settings = { ...(DEFAULT_SETTINGS ?? getSettings()), ...overrides };
    if (settings.chainProxy) settings.chainProxyParams = extractProxyParams(settings.chainProxy);
    if (settings.upstreamProxy) settings.upstreamParams = extractUpstreamParams(settings.upstreamProxy);
    await setSettings(mockEnv(settings));
}

const vmessChain = () => {
    const conf = {
        v: '2', ps: 'chain', add: 'chain.example.com', port: '443',
        id: '33333333-3333-3333-3333-333333333333', aid: '0', scy: 'auto',
        net: 'ws', type: 'none', host: 'chain.example.com', path: '/vmess', tls: 'tls', sni: 'chain.example.com'
    };
    return `vmess://${Buffer.from(JSON.stringify(conf)).toString('base64')}`;
};

const scenarios = [
    { name: 'normal', fragment: false },
    { name: 'fragment', fragment: true },
    { name: 'raw', fragment: false, settings: { ports: [443, 80, 8443] } },
    {
        name: 'chain-vless-reality', fragment: false,
        settings: { chainProxy: 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?security=reality&sni=chain.example.com&fp=chrome&pbk=bmXOC%2BF1FxEMF9dyiK2H5%2F1SUtzH0JuVo51h2wPfgyo%3D&sid=1a2b3c4d&spx=%2F&type=tcp&encryption=none' }
    },
    {
        name: 'chain-vless-ws', fragment: false,
        settings: { chainProxy: 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=ws&security=tls&sni=chain.example.com&host=chain.example.com&path=%2Fvl&encryption=none&flow=xtls-rprx-vision' }
    },
    {
        name: 'chain-xhttp', fragment: false,
        settings: { chainProxy: 'vless://44444444-4444-4444-4444-444444444444@chain.example.com:443?type=xhttp&mode=stream-one&security=tls&sni=chain.example.com&host=chain.example.com&path=%2Fxb&encryption=none&extra=%7B%22maxConcurrency%22%3A8%7D' }
    },
    { name: 'chain-vmess', fragment: false, settings: { chainProxy: vmessChain() } },
    {
        name: 'chain-trojan', fragment: false,
        settings: { chainProxy: 'trojan://password@chain.example.com:443?type=ws&security=tls&sni=chain.example.com&host=chain.example.com&path=%2Ftr' }
    },
    {
        name: 'chain-ss', fragment: false,
        settings: { chainProxy: `ss://${Buffer.from('chacha20-ietf-poly1305:secret').toString('base64')}@chain.example.com:443?type=ws&security=tls&sni=chain.example.com&path=%2Fss` }
    },
    {
        name: 'chain-socks', fragment: false,
        settings: { chainProxy: `socks://${Buffer.from('user:pass').toString('base64')}@chain.example.com:1080` }
    },
    {
        name: 'chain-http', fragment: false,
        settings: { chainProxy: `http://${Buffer.from('user:pass').toString('base64')}@chain.example.com:8080` }
    },
    {
        name: 'kitchen-sink', fragment: false,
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
            blockUDP443: true, bypassRussia2: false,
            customBypassRules: ['example.org', '8.8.8.8'],
            customBlockRules: ['ads.example.com'],
            warpEndpoints: ['162.159.192.1:2408', '[2606:4700:d0:c0::1]:2408']
        }
    },
    { name: 'warp', fragment: false, warp: {} },
    { name: 'warp-pro', fragment: false, warp: { pro: true } },
    { name: 'warp-knocker', fragment: false, warp: { pro: true, knocker: true } }
];

const results = [];
const warningsCounter = new Map();
const cfgDir = join(OUT_DIR, 'configs');
mkdirSync(cfgDir, { recursive: true });

for (const scenario of scenarios) {
    let configs;
    try {
        await boot(scenario.settings);
        const res = scenario.warp
            ? await getXrWarpConfigs(!!scenario.warp.pro, !!scenario.warp.knocker)
            : await getXrCustomConfigs(scenario.fragment);
        configs = await res.json();
    } catch (error) {
        results.push({
            scenario: scenario.name,
            config: '(generation)',
            ok: false,
            message: String(error?.stack ?? error).split('\n').slice(0, 4).join('\n')
        });
        continue;
    }

    for (const [index, config] of configs.entries()) {
        const file = join(cfgDir, `${scenario.name}-${String(index).padStart(2, '0')}.json`);
        writeFileSync(file, JSON.stringify(config, null, 2));
        const run = spawnSync(XRAY_BIN, ['run', '-test', '-c', file], {
            encoding: 'utf8',
            env: { ...process.env, XRAY_LOCATION_ASSET: pathDirname(XRAY_BIN) }
        });
        const output = `${run.stdout ?? ''}${run.stderr ?? ''}`.trim();
        const warnings = output.split('\n').filter(line => line.includes('[Warning]'))
            .map(line => line.replace(/^.*\[Warning\]\s*/, '').replace(/\s+/g, ' '));
        for (const warning of new Set(warnings)) {
            warningsCounter.set(warning, (warningsCounter.get(warning) ?? 0) + warnings.filter(w => w === warning).length);
        }

        const failure = run.status === 0 ? '' : output.split('\n').filter(line => line.includes('Failed to start')).join('\n');
        // Geo data codes are shipped by the client, not by the panel. Missing categories mean the
        // local .dat file is outdated, which is not a config generation bug.
        // Geo data codes ship with the client, so a missing category means the local .dat is outdated.
        const isGeoIssue = /illegal (domain|ip) rule|failed to (check|load) code .* from (geo(site|ip))\.dat/i.test(failure);
        // Xray >= 26.11.9 refuses VLESS/Trojan outbounds that are not encrypted towards a public
        // address, which is a client policy, not a config generation error.
        const isCorePolicy = /without TLS (or other encryption )?is prohibited/i.test(failure);

        results.push({
            scenario: scenario.name,
            config: config.remarks ?? pathDirname(file),
            ok: run.status === 0 || isGeoIssue,
            geo: isGeoIssue,
            policy: isCorePolicy,
            message: failure
        });
    }
}

const failed = results.filter(r => !r.ok);
const geoIssues = results.filter(r => r.geo);
const geoCategories = new Map();
for (const r of geoIssues) {
    for (const match of r.message.matchAll(/illegal (?:domain|ip) rule: (geo(?:site|ip):[^\s"]+)/g)) {
        geoCategories.set(match[1], (geoCategories.get(match[1]) ?? 0) + 1);
    }
}

console.log('\nWarnings reported by Xray:');
for (const [warning, count] of warningsCounter) console.log(`  x${count}: ${warning}`);

const policyIssues = results.filter(r => r.policy);
if (policyIssues.length) {
    console.log(`\nFAIL: ${policyIssues.length} config(s) use plaintext VLESS/Trojan towards a public address,`);
    console.log('which Xray >= 26.11.9 refuses to load. Such ports must not reach Xray configs.');
    for (const r of policyIssues) console.log(`  [r.${r.scenario}] ${r.config}`);
}

if (process.env.GITHUB_ACTIONS === 'true') {
    for (const r of failed) {
        const line = (r.message || '').split('\n').find(l => l.trim()) ?? 'no output';
        console.log(`::error::[${r.scenario}] ${line.replace(/\r/g, '').slice(0, 500)}`);
    }

    console.log(`::notice::${results.length - failed.length}/${results.length} Xray configs accepted`);
}

if (geoIssues.length) {
    console.log(`\nGeo data problems (client side .dat files, not panel bugs):`);
    for (const [category, count] of geoCategories) console.log(`  x${count}: ${category}`);
}
console.log(`\nChecked ${results.length} generated configs against Xray.`);
for (const r of failed) {
    console.log(`\nFAIL [${r.scenario}] ${r.config}\n${r.message}`);
}
console.log(`\n${failed.length} failed / ${results.length} checked (${geoIssues.length} geo data and ${policyIssues.length} core-policy problems reported separately)`);
process.exit(failed.length ? 1 : 0);

