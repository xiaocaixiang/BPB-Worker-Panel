import { getSettings } from '@settings';
import { base64DecodeUtf8, decodeUserInfo, safeError, tryBase64DecodeUtf8 } from '@common';
import { UpstreamProxy } from '#types/settings';

interface DnsResult {
    ipv4: string[];
    ipv6: string[];
}

export interface GeoAsset {
    rule: boolean;
    type: string;
    geosite: string;
    geoip?: string;
    geositeURL?: string;
    geoipURL?: string;
    dns?: string;
    format?: string;
}

export async function resolveDNS(domain: string, onlyIPv4 = false): Promise<DnsResult> {
    const dohBaseURL = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}`;
    const dohURLs = {
        ipv4: `${dohBaseURL}&type=A`,
        ipv6: `${dohBaseURL}&type=AAAA`,
    };

    try {
        const ipv4 = await fetchDNSRecords(dohURLs.ipv4, 1);
        const ipv6 = onlyIPv4 ? [] : await fetchDNSRecords(dohURLs.ipv6, 28);
        return { ipv4, ipv6 };
    } catch (error) {
        throw new Error(`Error resolving DNS for ${domain}: ${safeError(error)}`);
    }
}

export async function fetchDNSRecords(url: string, recordType: number): Promise<string[]> {
    try {
        const response = await fetch(url, { headers: { accept: 'application/dns-json' } });
        const data: any = await response.json();

        if (!data.Answer) return [];

        return data.Answer
            .filter((record: any) => record.type === recordType)
            .map((record: any) => record.data);

    } catch (error) {
        throw new Error(`Failed to fetch DNS records from ${url}: ${safeError(error)}`);
    }
}

export function getProtocols() {
    const { protocols } = getSettings();
    return protocols.split(',');
}

export async function getConfigAddresses(domain: string, isFragment: boolean): Promise<string[]> {
    const { enableIPv6, customCdnAddrs, cleanIPs } = getSettings();
    // A DoH outage must not turn every subscription link into an error page. The domain itself is
    // always a usable address, so keep generating the configs and let the client resolve it.
    const { ipv4, ipv6 } = await resolveDNS(domain, !enableIPv6).catch((error: unknown): DnsResult => {
        console.warn(`No DNS records resolved for ${domain}: ${safeError(error)}`);
        return { ipv4: [], ipv6: [] };
    });
    const addrs = [
        domain,
        ...ipv4,
        ...ipv6.map((ip: string) => `[${ip}]`),
        ...cleanIPs
    ];

    return addrs.concatIf(!isFragment, customCdnAddrs);
}

export function generateRemark(
    index: number,
    port: number,
    address: string,
    protocol: string,
    domain: string,
    isFragment: boolean,
    isChain: boolean
): string {
    const { cleanIPs, customCdnAddrs, customDomain, upstreamParams: { upstreamServer } } = getSettings();

    const chainSign = isChain ? '🔗 ' : '';
    const protoSign = protocol === _VL_ ? _VL_CAP_ : _TR_CAP_;

    const fragmentSign = isFragment ? 'F ' : '';
    const customDomainSign = domain === customDomain ? 'D ' : '';
    const customCdnSign = customCdnAddrs.includes(address) ? 'C ' : '';
    const configType = `${fragmentSign}${customDomainSign}${customCdnSign}`;

    let addressType;
    cleanIPs.includes(address)
        ? addressType = 'Clean IP'
        : addressType = isDomain(address) ? 'Domain' : isIPv4(address) ? 'IPv4' : isIPv6(address) ? 'IPv6' : '';

    return address === upstreamServer
        ? `💦 ${index}. ${chainSign}${protoSign} ${configType}- Upstream Proxy`
        : `💦 ${index}. ${chainSign}${protoSign} ${configType}- ${addressType} : ${port}`;
}

export function randomUpperCase(str: string): string {
    let result = '';

    for (let i = 0; i < str.length; i++) {
        result += Math.random() < 0.5 ? str[i].toUpperCase() : str[i];
    }

    return result;
}

export function getRandomString(lengthMin: number, lengthMax: number): string {
    let result = '';
    const charSet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const length = Math.floor(Math.random() * (lengthMax - lengthMin + 1)) + lengthMin;

    for (let i = 0; i < length; i++) {
        result += charSet.charAt(Math.floor(Math.random() * charSet.length));
    }

    return result;
}

export function generateWsPath(protocol: string): string {
    const proto = protocol === _VL_ ? 'vl' : 'tr';
    return `/${proto}/${getRandomString(16, 32)}`;
}

export function base64ToDecimal(base64: string): number[] {
    const binaryString = atob(base64);
    const hexString = Array
        .from(binaryString)
        .map(char => char.charCodeAt(0).toString(16).padStart(2, '0'))
        .join('');

    const decimalArray = hexString
        .match(/.{2}/g)!
        .map(hex => parseInt(hex, 16));

    return decimalArray;
}

export function isDomain(address: string): boolean {
    if (!address) return false;
    const domainRegex = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
    return domainRegex.test(address);
}

export function isIPv4(address: string): boolean {
    const ipv4Pattern = /^(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)(?:\/([0-9]|[1-2][0-9]|3[0-2]))?$/;
    return ipv4Pattern.test(address);
}

export function isIPv6(address: string): boolean {
    const ipv6Pattern = /^\[(?:(?:[a-fA-F0-9]{1,4}:){7}[a-fA-F0-9]{1,4}|(?:[a-fA-F0-9]{1,4}:){1,7}:|::(?:[a-fA-F0-9]{1,4}:){0,7}|(?:[a-fA-F0-9]{1,4}:){1,6}:[a-fA-F0-9]{1,4}|(?:[a-fA-F0-9]{1,4}:){1,5}(?::[a-fA-F0-9]{1,4}){1,2}|(?:[a-fA-F0-9]{1,4}:){1,4}(?::[a-fA-F0-9]{1,4}){1,3}|(?:[a-fA-F0-9]{1,4}:){1,3}(?::[a-fA-F0-9]{1,4}){1,4}|(?:[a-fA-F0-9]{1,4}:){1,2}(?::[a-fA-F0-9]{1,4}){1,5}|[a-fA-F0-9]{1,4}:(?::[a-fA-F0-9]{1,4}){1,6})\](?:\/(1[0-1][0-9]|12[0-8]|[0-9]?[0-9]))?$/;
    return ipv6Pattern.test(address);
}

export function isIPv4CIDR(value: string) {
    const ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)(?:\/(?:[0-9]|[1-2][0-9]|3[0-2]))?$/;
    return ipv4CidrRegex.test(value);
}

// Expands an IPv6 address into its 8 groups, or returns null when it is malformed.
export function expandIPv6Groups(address: string): number[] | null {
    if (!address || !/^[0-9A-Fa-f:]+$/.test(address)) return null;
    const parts = address.split('::');
    if (parts.length > 2) return null;

    const toGroups = (part: string): number[] | null => {
        if (part === '') return [];
        if (part.includes('::') || part.split(':').some(group => !/^[0-9A-Fa-f]{1,4}$/.test(group))) return null;
        return part.split(':').map(group => parseInt(group, 16));
    };

    const head = toGroups(parts[0]);
    const tail = parts.length === 2 ? toGroups(parts[1]) : [];
    if (!head || !tail) return null;
    if (parts.length === 1) return head.length === 8 ? head : null;

    const gap = 8 - head.length - tail.length;
    if (gap < 0) return null;
    return [...head, ...new Array(gap).fill(0), ...tail];
}

// The last 32 bits of a NAT64 /96 prefix carry the embedded IPv4 address, so they must be zero.
const NAT64_PREFIX_GROUPS = 6;

// Accepts "[2a02:898:146:64::]", "2a02:898:146:64::" and "64:ff9b::/96".
// Returns the canonical "[x:x:x:x::]" form used by the panel, or undefined when unusable.
export function normalizeNAT64Prefix(value: string): string | undefined {
    if (!value) return undefined;
    const trimmed = value.trim();
    const match = trimmed.match(/^\[?([0-9A-Fa-f:]+)\]?(?:\/(\d{1,3}))?$/);
    if (!match) return undefined;

    const [, address, prefixLength] = match;
    if (prefixLength !== undefined && Number(prefixLength) !== 96) return undefined;
    if (!isIPv6(address.includes('::') ? `[${address}]` : address) && !isIPv6CIDR(address)) return undefined;

    const groups = expandIPv6Groups(address);
    if (!groups || groups.length !== 8) return undefined;
    if (groups.slice(NAT64_PREFIX_GROUPS).some(group => group !== 0)) return undefined;

    const prefix = groups
        .slice(0, NAT64_PREFIX_GROUPS)
        .map(group => group.toString(16).replace(/^0+(?=.)/, ''));

    // The zero groups are already covered by "::", so drop them to keep the
    // canonical form readable: [2a02:898:146:64::] instead of [2a02:898:146:64:0:0::].
    while (prefix.length > 0 && prefix[prefix.length - 1] === '0') prefix.pop();

    return `[${prefix.join(':')}::]`;
}

export function normalizeNAT64Prefixes(values?: string[] | null): string[] {
    return (values ?? [])
        .map(value => normalizeNAT64Prefix(String(value ?? '')))
        .filter((value): value is string => !!value);
}

// Embeds an IPv4 address into the last 32 bits of a NAT64 /96 prefix.
// Returns the bracketed IPv6 literal, or undefined when prefix / address are unusable.
export function convertIPv4ToNAT64IPv6(ipv4Address: string, prefix: string): string | undefined {
    const normalizedPrefix = normalizeNAT64Prefix(prefix);
    if (!normalizedPrefix) return undefined;

    const octets = ipv4Address.split('.').map(Number);
    if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        return undefined;
    }

    const hex = octets.map(octet => octet.toString(16).padStart(2, '0'));
    return `${normalizedPrefix.slice(0, -1)}${hex[0]}${hex[1]}:${hex[2]}${hex[3]}]`;
}

export function isIPv6CIDR(value: string) {
    const ipv6CidrRegex = /^(?:(?:[a-fA-F0-9]{1,4}:){7}[a-fA-F0-9]{1,4}|(?:[a-fA-F0-9]{1,4}:){1,7}:|(?:[a-fA-F0-9]{1,4}:){1,6}:[a-fA-F0-9]{1,4}|(?:[a-fA-F0-9]{1,4}:){1,5}(?::[a-fA-F0-9]{1,4}){1,2}|(?:[a-fA-F0-9]{1,4}:){1,4}(?::[a-fA-F0-9]{1,4}){1,3}|(?:[a-fA-F0-9]{1,4}:){1,3}(?::[a-fA-F0-9]{1,4}){1,4}|(?:[a-fA-F0-9]{1,4}:){1,2}(?::[a-fA-F0-9]{1,4}){1,5}|[a-fA-F0-9]{1,4}:(?::[a-fA-F0-9]{1,4}){1,6}|:(?::[a-fA-F0-9]{1,4}){1,7}|::)(?:\/(?:12[0-8]|1[01]?[0-9]|[0-9]?[0-9]))?$/;
    return ipv6CidrRegex.test(value);
}

export function isValidUrl(value: string) {
    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (err) {
        return false;
    }
}

export function isBase64(str: string): boolean {
    if (!str || str.length % 4 !== 0) return false;
    return /^[A-Za-z0-9+/=\r\n]+$/.test(str);
}

export function isHex(str: string): boolean {
    return /^(?=(?:[0-9A-Fa-f]{2})*$)[0-9A-Fa-f]+$/.test(str);
}

export function getDomain(url: string) {
    try {
        const newUrl = new URL(url);
        const host = newUrl.hostname;
        const isHostDomain = isDomain(host);

        return {
            host,
            isHostDomain
        };
    } catch {
        return {
            host: '',
            isHostDomain: false
        };
    }
}

export function selectSniHost(address: string, domain: string) {
    const { customCdnAddrs, customCdnHost, customCdnSni } = getSettings();
    const isCustomAddr = customCdnAddrs.includes(address);
    const sni = isCustomAddr ? customCdnSni : randomUpperCase(domain);
    const host = isCustomAddr ? customCdnHost : domain;

    return { host, sni, allowInsecure: isCustomAddr };
}

export function parseHostPort(input: string, brackets?: boolean): { host: string, port: number } {
    const regex = /^(?:\[(?<ipv6>.+?)\]|(?<host>[^:]+))(:(?<port>\d+))?$/;
    const match = input.match(regex);

    if (!match || !match.groups) return { host: '', port: 0 };
    const { ipv6, host: plainHost, port: portStr } = match.groups;

    let host = ipv6 ?? plainHost ?? '';
    if (brackets && ipv6) host = `[${ipv6}]`;
    const port = portStr ? Number(portStr) : 0;

    return { host, port };
}

// Xray and sing-box both decode a REALITY public key as URL safe Base64 without padding, while
// servers keep publishing the classic Base64 form inside their vless:// links.
// Xray and sing-box both decode a REALITY public key as URL safe Base64 without padding,
// while servers keep publishing the classic Base64 form inside their vless:// links.
export function toRealityKey(publicKey: string): string {
    const converted = (publicKey ?? '').trim().replaceAll('+', '-').replaceAll('/', '_');
    let end = converted.length;

    while (end > 0 && converted[end - 1] === '=') end--;

    return converted.slice(0, end);
}

export function isHttps(port: number): boolean {
    const { httpsPorts } = getSettings();
    return httpsPorts.includes(port);
}

const isBypass = (type: string) => type === 'direct';
const isBlock = (type: string) => type === 'block';

export function accRoutingRules(geoAssets: GeoAsset[]) {
    const {
        customBypassRules,
        customBypassSanctionRules,
        customBlockRules
    } = getSettings();

    return {
        bypass: {
            geosites: geoAssets
                .filter(rule => isBypass(rule.type))
                .map(rule => rule.geosite),
            geoips: geoAssets
                .filter(rule => isBypass(rule.type) && rule.geoip)
                .map(rule => rule.geoip!),
            domains: [
                ...customBypassRules.filter(isDomain),
                ...customBypassSanctionRules.filter(isDomain)
            ],
            ips: customBypassRules.filter(rule => !isDomain(rule))
        },
        block: {
            geosites: geoAssets
                .filter(rule => isBlock(rule.type))
                .map(rule => rule.geosite),
            geoips: geoAssets
                .filter(rule => isBlock(rule.type) && rule.geoip)
                .map(rule => rule.geoip!),
            domains: customBlockRules.filter(isDomain),
            ips: customBlockRules.filter(rule => !isDomain(rule))
        }
    };
}

export function accDnsRules(geoAssets: GeoAsset[]) {
    const {
        localDNS,
        antiSanctionDNS,
        customBypassRules,
        customBypassSanctionRules,
        customBlockRules
    } = getSettings();

    return {
        bypass: {
            localDNS: {
                geositeGeoips: geoAssets
                    .filter(({ type, geoip, dns }) => isBypass(type) && geoip && dns === localDNS)
                    .map(({ geosite, geoip }) => ({ geosite, geoip })),
                geosites: geoAssets
                    .filter(({ type, geoip, dns }) => isBypass(type) && !geoip && dns === localDNS)
                    .map(rule => rule.geosite),
                domains: customBypassRules.filter(isDomain)
            },
            antiSanctionDNS: {
                geosites: geoAssets
                    .filter(rule => isBypass(rule.type) && rule.dns === antiSanctionDNS)
                    .map(rule => rule.geosite),
                domains: customBypassSanctionRules.filter(isDomain)
            }
        },
        block: {
            geosites: geoAssets
                .filter(rule => isBlock(rule.type))
                .map(rule => rule.geosite),
            domains: customBlockRules.filter(isDomain)
        }
    };
}

export function toRange(min?: number, max?: number) {
    if (!min || !max) return undefined;
    if (min === max) return String(min);
    return `${min}-${max}`;
}

Array.prototype.concatIf = function <T>(condition: boolean, concat: T | T[]): T[] {
    if (!condition) return this;
    if (Array.isArray(concat)) return [...this, ...concat];
    return [...this, concat]
}

Object.prototype.omitEmpty = function <T>(): T | undefined {
    if (Object.keys(this).length === 0) return undefined;
    return this as T;
}

export function extractProxyParams(chainProxy: string) {
    if (!chainProxy) return {};

    const url = new URL(chainProxy);
    const protocol = url.protocol.slice(0, -1);
    const stdProtocol = protocol === 'ss' ? _SS_ : protocol.replace('socks5', 'socks');
    // Percent-encoded userinfo would otherwise keep "%3D" instead of the Base64 padding "=".
    const username = decodeUserInfo(url.username);

    if (stdProtocol === _VM_) {
        // URL parsing lower-cases the host, which corrupts the case-sensitive Base64 payload,
        // so the VMess link is read from the raw string instead.
        const payload = chainProxy.slice(chainProxy.indexOf('//') + 2).split(/[?#]/)[0];
        const config = JSON.parse(base64DecodeUtf8(payload));
        return {
            protocol: stdProtocol,
            uuid: config.id,
            server: config.add,
            port: +config.port,
            aid: +config.aid,
            type: config.net,
            headerType: config.type,
            serviceName: config.path,
            authority: config.authority,
            path: config.path || undefined,
            host: config.host || undefined,
            security: config.tls,
            sni: config.sni,
            fp: config.fp,
            alpn: config.alpn || undefined
        };
    }

    const configParams: Record<string, string | number | undefined> = {
        protocol: stdProtocol,
        server: url.hostname,
        port: +url.port
    };

    const parseParams = (queryParams: boolean, customParams: Record<string, string | undefined>) => {
        if (queryParams) {
            for (const [key, value] of url.searchParams) {
                configParams[key] = value || undefined;
            }
        }

        return {
            ...configParams,
            ...customParams
        };
    }

    switch (stdProtocol) {
        case _VL_:
            return parseParams(true, {
                uuid: username
            });

        case _TR_:
            return parseParams(true, {
                password: username
            });

        case _SS_:
            const auth = tryBase64DecodeUtf8(username) ?? username;
            const [first, ...rest] = auth.split(':');
            return parseParams(true, {
                method: first,
                password: rest.join(':')
            });

        case 'socks':
        case 'http':
            let user, pass;
            const userInfo = tryBase64DecodeUtf8(username);
            if (userInfo?.includes(':')) {
                const parts = userInfo.split(':');
                user = parts.shift();
                pass = parts.join(':');
            } else {
                user = username || undefined;
                pass = decodeUserInfo(url.password) || undefined;
            }

            return parseParams(false, {
                user: user || undefined,
                pass: pass || undefined
            });

        default:
            return {};
    }
}

export function extractUpstreamParams(upstreamProxy: string): UpstreamProxy {
    let upstreamServer, upstreamPort;
    if (upstreamProxy) ({ host: upstreamServer, port: upstreamPort } = parseHostPort(upstreamProxy, true));
    return { upstreamServer, upstreamPort };
}