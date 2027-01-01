#!/usr/bin/env node
// Runtime checks for the tunnel itself. They drive the real worker entry point through the VLESS and
// Trojan WebSocket handlers with a fake socket layer, and assert which address the panel finally
// dials. That is what proves the Proxy IP and NAT64 prefix settings really take effect.
// Run: node tests/tunnel.mjs
import { build } from 'esbuild';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join, dirname as pathDirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { createHash } from 'node:crypto';
import pkg from '../package.json' with { type: 'json' };

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', '.xray-test', 'tunnel');
const HOST = 'tun.example.workers.dev';
const VL_UUID = '11111111-1111-4111-a111-111111111111';
const TR_PASS = '22222222-2222-2222-2222-222222222222';
const DOH_IPV4 = '104.16.1.1';
const DEFAULT_PREFIXES = ['[2602:fc59:b0:64::]', '[2602:fc59:11:64::]'];
const ENCODED_SUFFIX = '6810:0101';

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
    alias: { 'cloudflare:sockets': join(__dirname, 'cf-sockets-tunnel-stub.mjs') },
    define: { VERSION: JSON.stringify(pkg.version) },
    tsconfig: join(__dirname, '..', 'tsconfig.json')
});

const bundlePath = join(OUT_DIR, 'harness.mjs');
writeFileSync(bundlePath, bundle.outputFiles[0].text);
const { panelWorker } = await import(pathToFileURL(bundlePath).href);
const record = globalThis.__tunnelRecord;

let dohAnswers = true;
globalThis.fetch = async (input) => {
    const url = new URL(typeof input === 'string' ? input : input.url);

    if (url.hostname === 'cloudflare-dns.com') {
        if (!dohAnswers) return new Response(JSON.stringify({ Status: 0, AD: true, Name: url.searchParams.get('name') }), { status: 200, headers: { 'Content-Type': 'application/dns-json' } });
        const name = url.searchParams.get('name');
        const Answer = url.searchParams.get('type') === 'A' && !String(name).startsWith('nxdomain')
            ? [{ type: 1, data: DOH_IPV4 }]
            : undefined;

        return new Response(JSON.stringify({ Status: 0, AD: true, Name: name, Answer }), {
            status: 200,
            headers: { 'Content-Type': 'application/dns-json' }
        });
    }

    throw new Error('unexpected outbound call: ' + url.href);
};

function embedded(overrides) {
    return {
        accID: 'acc', accEmail: 'Owner@Example.com', apiToken: 'bogus-cf-token',
        vlUUID: VL_UUID, trPass: TR_PASS, securePath: 'secret',
        proxyIpMode: 'proxyip', proxyIPs: [], prefixes: [],
        mainDomain: HOST, fallback: '', dohUrl: '',
        ...overrides
    };
}

function uuidBytes(uuid) {
    const hex = uuid.replaceAll('-', '');
    return Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

// VLESS request header: version, UUID, option length, command, port, address type, address.
function vlessHeader(target, port, kind) {
    const addressBytes = kind === 'ipv4'
        ? target.split('.').map(Number)
        : [target.length, ...Array.from(new TextEncoder().encode(target))];
    const atype = kind === 'ipv4' ? 1 : 2;
    const payload = new Uint8Array(8);
    const buffer = new Uint8Array(1 + 16 + 1 + 1 + 2 + 1 + addressBytes.length + payload.length);
    const view = new DataView(buffer.buffer);
    let i = 0;

    buffer[i++] = 0;
    buffer.set(uuidBytes(VL_UUID), i); i += 16;
    buffer[i++] = 0;
    buffer[i++] = 1;
    view.setUint16(i, port); i += 2;
    buffer[i++] = atype;
    buffer.set(addressBytes, i); i += addressBytes.length;
    buffer.set(payload, i); i += payload.length;

    return Buffer.from(buffer).toString('base64url');
}

// Trojan request header: sha224(password), CRLF, SOCKS5 command, address type, address, port.
function trojanHeader(target, port, password = TR_PASS) {
    const hash = createHash('sha224').update(password).digest('hex');
    const addressBytes = new TextEncoder().encode(target);
    const buffer = Buffer.alloc(56 + 2 + 1 + 1 + 1 + addressBytes.length + 2);
    let i = 0;

    buffer.write(hash, i, 'ascii'); i += 56;
    buffer.write('\r\n', i, 'ascii'); i += 2;
    buffer[i++] = 1;
    buffer[i++] = 3;
    buffer[i++] = addressBytes.length;
    buffer.set(addressBytes, i); i += addressBytes.length;
    buffer.writeUInt16BE(port, i);

    return buffer.toString('base64url');
}

function reset() {
    record.connects.length = 0;
    record.closed.length = 0;
    record.serverSocket = undefined;
}

async function waitFor(condition, timeoutMs = 3000) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        if (condition()) return true;
        await new Promise(resolve => setTimeout(resolve, 20));
    }

    return condition();
}

async function tunnel({ protocol, header, settings, target, port, kind }) {
    reset();
    globalThis.EMBEDED_SETTINGS = embedded(settings);

    const request = new Request('https://' + HOST + '/' + protocol, {
        headers: {
            Upgrade: 'websocket',
            'sec-websocket-protocol': header
        }
    });

    const response = await panelWorker.fetch(request, {});
    await waitFor(() => record.connects.length >= 2 || record.closed.length > 0);

    return { response, connects: record.connects.slice(), closed: record.closed.slice() };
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

const describe = (result) => JSON.stringify(result.connects.map(({ hostname, port }) => ({ hostname, port })));

// ---------- Proxy IP mode ----------
const proxyIp = await tunnel({
    protocol: 'vl',
    header: vlessHeader('www.gstatic.com', 443, 'domain'),
    settings: { proxyIpMode: 'proxyip', proxyIPs: ['proxy.example.com:8443'] },
    target: 'www.gstatic.com',
    port: 443
});

expect('VLESS first dial uses the requested target',
    proxyIp.connects[0]?.hostname === 'www.gstatic.com' && proxyIp.connects[0]?.port === 443, describe(proxyIp));
expect('Proxy IP retry dials the configured host and port',
    proxyIp.connects[1]?.hostname === 'proxy.example.com' && proxyIp.connects[1]?.port === 8443, describe(proxyIp));

const proxyIpNoPort = await tunnel({
    protocol: 'vl',
    header: vlessHeader('www.gstatic.com', 2053, 'domain'),
    settings: { proxyIpMode: 'proxyip', proxyIPs: ['[2606:4700:4700::1111]'] },
    target: 'www.gstatic.com',
    port: 2053
});
expect('a Proxy IP without a port keeps the requested port',
    proxyIpNoPort.connects[1]?.hostname === '[2606:4700:4700::1111]' && proxyIpNoPort.connects[1]?.port === 2053,
    describe(proxyIpNoPort));

const proxyIpEmpty = await tunnel({
    protocol: 'vl',
    header: vlessHeader('www.gstatic.com', 443, 'domain'),
    settings: { proxyIpMode: 'proxyip', proxyIPs: [] },
    target: 'www.gstatic.com',
    port: 443
});
expect('an empty Proxy IP list falls back to the public one',
    proxyIpEmpty.connects[1]?.hostname === 'bpb.yousef.isegaro.com', describe(proxyIpEmpty));

// ---------- NAT64 prefix mode ----------
const nat64IPv4 = await tunnel({
    protocol: 'vl',
    header: vlessHeader(DOH_IPV4, 443, 'ipv4'),
    settings: { proxyIpMode: 'prefix', prefixes: ['[2602:fc59:b0:64::]'] },
    target: DOH_IPV4,
    port: 443
});
expect('NAT64 embeds the requested IPv4 into the configured prefix',
    nat64IPv4.connects[1]?.hostname === '[2602:fc59:b0:64::' + ENCODED_SUFFIX + ']' && nat64IPv4.connects[1]?.port === 443,
    describe(nat64IPv4));

const nat64Domain = await tunnel({
    protocol: 'vl',
    header: vlessHeader('www.gstatic.com', 8443, 'domain'),
    settings: { proxyIpMode: 'prefix', prefixes: ['64:ff9b::'] },
    target: 'www.gstatic.com',
    port: 8443
});
expect('NAT64 resolves a domain target before embedding it',
    nat64Domain.connects[1]?.hostname === '[64:ff9b::' + ENCODED_SUFFIX + ']' && nat64Domain.connects[1]?.port === 8443,
    describe(nat64Domain));

const nat64Defaults = await tunnel({
    protocol: 'vl',
    header: vlessHeader(DOH_IPV4, 443, 'ipv4'),
    settings: { proxyIpMode: 'prefix' },
    target: DOH_IPV4,
    port: 443
});
const expectedDefaults = DEFAULT_PREFIXES.map(prefix => prefix.slice(0, -1) + ENCODED_SUFFIX + ']');
expect('a deployment without embedded prefixes still uses the built-in USA prefixes',
    expectedDefaults.includes(nat64Defaults.connects[1]?.hostname), describe(nat64Defaults));

const nat64NoAnswer = await tunnel({
    protocol: 'vl',
    header: vlessHeader('nxdomain.example.com', 443, 'domain'),
    settings: { proxyIpMode: 'prefix', prefixes: ['[2602:fc59:b0:64::]'] },
    target: 'nxdomain.example.com',
    port: 443
});
expect('an unresolvable target closes the tunnel instead of dialing garbage',
    nat64NoAnswer.connects.length === 1 && nat64NoAnswer.closed.some(entry => entry.code === 1011),
    describe(nat64NoAnswer) + ' closed=' + JSON.stringify(nat64NoAnswer.closed));

const nat64DoHDown = await (async () => {
    dohAnswers = false;
    const result = await tunnel({
        protocol: 'vl',
        header: vlessHeader('www.gstatic.com', 443, 'domain'),
        settings: { proxyIpMode: 'prefix', prefixes: ['[2602:fc59:b0:64::]'] },
        target: 'www.gstatic.com',
        port: 443
    });
    dohAnswers = true;
    return result;
})();
expect('a DoH outage closes the tunnel and never breaks the worker',
    nat64DoHDown.connects.length === 1 && nat64DoHDown.closed.some(entry => entry.code === 1011),
    describe(nat64DoHDown) + ' closed=' + JSON.stringify(nat64DoHDown.closed));

// ---------- Trojan shares the same retry logic ----------
const trojanTunnel = await tunnel({
    protocol: 'tr',
    header: trojanHeader('www.gstatic.com', 443),
    settings: { proxyIpMode: 'prefix', prefixes: ['[2602:fc59:b0:64::]'] },
    target: 'www.gstatic.com',
    port: 443
});
expect('Trojan over WebSocket reuses the NAT64 retry',
    trojanTunnel.connects[0]?.hostname === 'www.gstatic.com' &&
    trojanTunnel.connects[1]?.hostname === '[2602:fc59:b0:64::' + ENCODED_SUFFIX + ']',
    describe(trojanTunnel));

// ---------- credential gates ----------
const wrongUser = await tunnel({
    protocol: 'vl',
    header: vlessHeader('www.gstatic.com', 443, 'domain'),
    settings: { vlUUID: '33333333-3333-4333-a333-333333333333' },
    target: 'www.gstatic.com',
    port: 443
});
expect('a wrong VLESS UUID never opens a connection', wrongUser.connects.length === 0, describe(wrongUser));

const wrongPass = await tunnel({
    protocol: 'tr',
    header: trojanHeader('www.gstatic.com', 443, 'wrong-password'),
    settings: { proxyIpMode: 'proxyip', proxyIPs: ['proxy.example.com'] },
    target: 'www.gstatic.com',
    port: 443
});
expect('a wrong Trojan password never opens a connection', wrongPass.connects.length === 0, describe(wrongPass));

// ---------- routing ----------
const unknownTunnel = await tunnel({
    protocol: 'nope',
    header: vlessHeader('www.gstatic.com', 443, 'domain'),
    settings: {},
    target: 'www.gstatic.com',
    port: 443
});
expect('an unknown tunnel path opens nothing', unknownTunnel.connects.length === 0, describe(unknownTunnel));

console.log('');
console.log(passed + ' checks passed, ' + failures.length + ' failed');
for (const failure of failures) console.log('FAIL ' + failure);
process.exit(failures.length ? 1 : 0);