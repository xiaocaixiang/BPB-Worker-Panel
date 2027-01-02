# Fork patch release v5.2.2 (BPB v5.1.1 based)

Everything below is what this fork changes on top of upstream BPB Panel v5.1.1.

## New in v5.2.2

- Same class of bug as v5.2.1, on the runtime side: `renderError` substituted the message with
  `.replace('__ERROR_MESSAGE__', safeError(error))`. Used as a string, `String.replace` expands `$&`, `$'`
  and `` $` `` **inside the replacement**, so an error message containing any of them came out mangled - and
  this panel shows messages built from Cloudflare API responses, URLs and tokens. All four page renderers
  (`error`, `login`, `panel`, `proxy-ip`) now substitute through functions, and two unit checks pin the
  behaviour: a message containing "$& $' $`" must reach the page verbatim, and `__ICON__` must still be
  replaced.
- The Chinese heading `Xray Fragment（握手分片）` overlapped the section help icon on narrow screens
  (measured -11px at a 379px viewport; every other heading cleared it by 89px or more). It is now
  `Xray Fragment 分片`, and the full explanation stays on the section tooltip.
- Verified in a real browser against the built bundle served by workerd, not only through the API: first
  run shows the Chinese Set Password modal with no email field and its close button disabled, logging in
  with the password alone lands on the panel, every accordion / subscription tab / port checkbox / noise
  block / client row renders Chinese, the QR modal title round-trips the Chinese subscription label
  (`💦 BPB 普通配置`) and the QR endpoint accepts it, and no accordion label overlaps its help icon.

## New in v5.2.1

- The build no longer corrupts the panel bundle. `scripts/build.js` filled the page templates with
  `String.replace('/* JS_PLACEHOLDER */', code)`, and a *string* replacement makes `String.replace` expand the
  `$&` pattern - which the panel script really does contain, in the Trojan password charset
  `...0123456789!@$&*_-+;:.,`. Every bundle from BPB v5.0.0 through v5.2.0 therefore shipped that charset with
  the literal text `/* JS_PLACEHOLDER */` spliced into its middle, so the random Trojan password button could
  hand out a password containing a space, and could never produce `$` or `&`. The two replacements are functions
  now, and the build throws if a placeholder ever survives bundling, so this cannot come back quietly.

## New in v5.2.0

- The panel no longer asks for the Cloudflare account email. The first run "Set Password" form and the login
  form both take the panel password only, so a forgotten or mistyped address can never lock the owner out, and a
  stale email left by a cached page is simply ignored. `resetPassword` also validates the password on the server
  with the same rule the form uses (at least 8 characters, one capital letter, one digit); before, the API stored
  whatever it was sent, including an empty string.
  **Trade-off, stated on purpose:** that email was the only secret that stopped a stranger who learned the panel
  path from claiming the panel first. The panel path is still the secret, so set the password immediately after
  deploying and never share the path.
- The whole user facing front end is Chinese now, and the wording is more explicit: the login page, the error
  page, the Proxy IP page, every panel label, every confirmation and toast, the subscription tab labels
  (`普通配置` / `分片配置` / `Raw 原始配置` / `Warp` / `Warp Pro`) and the Telegram bot replies. Fields where a
  wrong value is costly explain themselves - Proxy IP versus NAT64, Fragment, TLS versus non-TLS ports, sanctions
  rules, the geo categories Xray dropped, noise, import / export and the panel path - as a tooltip, or as a
  visible note where a tooltip would be missed.
- Nothing about the wiring changed: Material Symbols ligature names, protocol names, TLS fingerprint values, the
  `id` / `name` / `for` / `onclick` attributes, `__VERSION__` / `__ICON__` and the CSS / JS placeholders are all
  untouched, so no generated config and no route moved.
- `tests/e2e.mjs` (105 checks): the first password can be set with no username at all, a weak or empty first
  password is rejected, the password cannot be changed without a session, an account email left in the login body
  is ignored, the password alone issues a session, and the shipped page sources are asserted to be Chinese and
  free of the email field.

## New in v5.1.12

- Pages deployments: the post-upload poll budget is cut from 60s to 20s. A panel hosted on Pages runs that wait
  inside its own request, and the deployment already exists once the upload POST returns, so a long poll can only
  make the panel request itself time out and look like the save failed. It now gives up early and logs that the
  deployment is still building.
- `tests/e2e.mjs` (97 checks) covers the Pages path: with `CF_PAGES=1` the settings save and the panel self update
  must go to `/pages/projects/<name>/deployments` and never to `/workers/scripts/<name>`, and the uploaded form
  must be a production branch upload (`branch=main`) that really carries the new NAT64 prefix and Fallback domain.
  Without `CF_PAGES` exactly those checks fail, so they test the routing rather than the mock.

## New in v5.1.11

- The Fallback domain no longer sees the panel URL. The forwarded request kept the browser `Referer` / `Origin`
  headers, so a request that started on the panel handed the full panel URL - including the secret path - to the
  fallback site. Both headers are stripped now, together with Cookie / Authorization / Host.
- The camouflage itself is now covered by tests (`tests/e2e.mjs`, 94 checks): the original path and query are
  forwarded, the request method is preserved, the fallback status code and its `Location` redirect are passed
  through untouched, the fallback Content-Type survives, and the fallback site never receives the worker host.
  Reverting the header strip makes exactly those checks fail.

## New in v5.1.10

- The Fallback Domain no longer receives the panel session cookie. `fallback()` forwarded the incoming request
  headers unchanged, so every request that hit the fallback path handed the panel `jwtToken` cookie (and any
  Authorization header) to a third party domain. Those headers are now stripped before the rewrite. The fallback
  site never needs them: a browser only ever sends cookies for the worker origin, not for the fallback origin.
- An unreachable Fallback domain now behaves exactly like no Fallback domain (404 `Not Found`). Before, the failed
  fetch escaped to `renderError`, so every unknown path answered **HTTP 200 with the panel error page**, and that
  page embeds the raw error message (`__ERROR_MESSAGE__`) - a broken front page, an information leak and a clean
  fingerprint of a BPB worker for anyone probing the host.
- `tests/e2e.mjs`: the Fallback domain round trip is now asserted end to end - the saved domain really lands in the
  re-deployed script, an authenticated request still reaches the fallback site, and the forwarded request carries
  no Cookie / Authorization header (verified by temporarily reverting the fix: the check fails with ["cookie"]).

## New in v5.1.9

- A subscription no longer dies when the DoH lookup fails. `getConfigAddresses` now logs the failure and keeps
  generating the configs from the domain itself (plus Clean IPs / Custom CDN addresses), instead of answering
  every `sub/*` route with the error page.
- Added `tests/tunnel.mjs` (`npm run test:tunnel`), which drives the real VLESS and Trojan WebSocket handlers
  with a fake socket layer and asserts which address the tunnel finally dials. It proves the Proxy IP retry,
  the NAT64 `[prefix + embedded IPv4]` retry, the built-in prefix fallback when the deployment has none embedded,
  that an unresolvable target closes the tunnel instead of dialing garbage, and that a wrong UUID or password
  never opens a connection. It runs in CI as a blocking step.

## Xray-core >= 26.11.9 / 26.12.22 compatibility

Xray removed the nested outbound formats, so every downloaded/subscription Xray config failed to start with:
`The feature VLESS outbound "settings.vnext" has been removed and migrated to flat "settings"`.

- All Xray outbounds are now generated in the flat form (VLESS, VMess, Trojan, Shadowsocks, SOCKS, HTTP).
- Chain proxy multiplexing is emitted as `settings.multiplex` (new cores) next to the legacy `mux` (older cores).
- REALITY chain proxies: the `pbk` of a vless:// link is normalized to URL safe Base64 without padding, because
  Xray >= 26.7 rejects the classic `base64` form with `invalid "password"`.
- `freedom.domainStrategy` is also set as `streamSettings.sockopt.domainStrategy`, which is where new cores migrate it.
- Added `tests/xray-compat.mjs`, which generates every panel Xray config and validates each one with a real Xray binary
  (`XRAY_BIN=./xray node tests/xray-compat.mjs`). Current result: 181 configs, 0 rejected by Xray 26.12.31.
- Added `tests/singbox-compat.mjs` (`SINGBOX_BIN=./sing-box npm run test:singbox`), which validates every sing-box
  config with a real sing-box core (12 configs, all accepted by sing-box 1.14.13), plus CI jobs for both so this is
  checked on every release.
- Known sing-box deprecation, intentionally kept: `dns.independent_cache` is deprecated in sing-box 1.14 and is to
  be removed in 1.16. Dropping it now would change DNS cache behaviour on the 1.12 / 1.13 clients this panel still
  supports, so it stays until the minimum supported sing-box version is raised.
- Added `tests/clash-compat.mjs` (`MIHOMO_BIN=./mihomo npm run test:clash`): every clash / Clash Meta config the
  panel offers is now validated with a real mihomo core too - 14 configs, all accepted by mihomo 1.19.36. The
  rule provider files and the geo data files are pre-seeded, so the check itself needs no network.
- The panel still keeps the wider port list for sing-box and clash, which both accept plaintext outbounds.

## Plaintext ports are no longer offered to Xray clients

Xray >= 26.11.9 rejects an unencrypted VLESS / Trojan outbound to a public address
(`vless without TLS ... is prohibited`), which made every config built on ports 80 / 8080 / 2052 ... unusable.

- Xray JSON configs and the Xray Raw subscription now contain TLS ports only (plus your upstream proxy).
- The sing-box and clash subscriptions keep the HTTP ports, because those cores still accept them.
- Nothing to configure: a port that cannot work in a core is simply not offered for that core.
- If a settings entry selected HTTP ports only (older installs predate the "at least one TLS port" check), the
  panel now falls back to the standard Cloudflare HTTPS ports instead of returning an empty subscription.

## Panel self update now uses this fork

- Added the `_update_repo_` global, and the "Update panel" button / `worker.js` download now come from
  `xiaocaixiang/BPB-Worker-Panel` releases instead of upstream, so the patched build is not silently replaced
  by an unpatched one. The version check reads this fork `package.json`.
- Releases are published automatically: pushing a `v<version>` tag (or running the Build and Release workflow
  manually) builds `worker.js` and creates the GitHub release. The fork had no release before, which is why
  the install scripts and the panel update could not download anything.
- A non blocking `Validate generated Xray configs` job generates every panel config and loads each one with a real
  (pinned) Xray core, so a future core release that changes the accepted config format is caught by CI.
  GitHub disabled Actions on both forks by default, so it has to be enabled once under Settings - Actions.
- The upstream `Build Github Pages` workflow was removed from this fork: it only served to publish the
  documentation site, and on a fork it just created a `gh-pages` branch nobody reads (forks do not inherit Pages).
  All help links still open the upstream documentation site; only `docs/NAT64Prefixes.md`, which this fork rewrote,
  is now opened from the fork itself.

## Settings fixes

- NAT64 Prefixes: `[IPv6]`, plain `IPv6` and `IPv6/96` are all accepted and normalized to `[IPv6]`; prefixes whose
  last 32 bits are not zero are rejected with a clear message instead of silently doing nothing.
- Saving Proxy IP / NAT64 / Fallback / DoH no longer depends on an unannounced Pages deployment: uploads now target
  the project production branch and wait until the deployment is created.
- A failed script re-deploy is reported as a warning; the KV part of the settings is still saved.
- A deployed panel with no NAT64 prefix - which is the normal case, because BPB Wizard embeds `prefixes: []` -
  now falls back to `[2602:fc59:b0:64::]` and `[2602:fc59:11:64::]` instead of leaving the NAT64 mode unusable.
  `docs/NAT64Prefixes.md` marks these two, and the panel field placeholder shows one of them.
- Missing/undefined list settings can no longer crash validation or the panel UI, so one bad field no longer blocks saving.
- Upgrading inside the same major version keeps existing settings instead of resetting them.
- The NAT64 fallback path no longer leaves an unhandled rejection when the target domain has no IPv4 record:
  the connection is closed with a clear log message instead.

## Chain proxy fixes

- clash configs: the REALITY key normalization added in v5.1.6 landed on the wrong field. It rewrote the
  WireGuard peer key of the Warp proxies and left `reality-opts.public-key` untouched, which is the opposite of
  what the cores want. mihomo 1.19.36 rejects both mistakes on the exact configs the panel produced:
  `decode peer public key: illegal base64 data at input byte 5` for the Warp key in URL safe form, and
  `invalid REALITY public key` for the chain key in classic Base64 form. Both fields are now correct.
- sing-box configs: an xHTTP chain proxy is no longer emitted. sing-box 1.14 has no xHTTP transport at all
  (only http, ws, quic, grpc and httpupgrade), so every chained sing-box proxy built on an xHTTP chain silently
  fell back to bare TCP and could never connect. Such a config now contains the direct proxies only.

- xhttp chain links keep their `extra` parameter (it was parsed out of the link and then dropped), and a
  missing or malformed `extra` no longer throws while the subscription is generated. The clash configs had the
  same bug one level further: both `mode` and `extra` were dropped for chain proxies.
- REALITY chain proxies in the sing-box and clash configs: the `pbk` of a vless:// link is normalized the same way
  as for Xray, because sing-box also decodes it as URL safe Base64 without padding. Verified with sing-box 1.14.13:
  with the classic Base64 key the config is refused (`decode public_key: illegal base64 data at input byte 5`),
  after normalization it loads. The WireGuard peer key is deliberately left untouched (it is standard Base64).
- `toRealityKey` moved to the shared core utils, since all three cores need it.
- Saving panel settings writes the KV part first and only then re-deploys the script, so a failing re-deploy can
  no longer leave a background deployment running that the response reported as failed.

- `ss://`, `socks://` and `http://` chain links whose Base64 credentials contain padding (`=`) are parsed correctly
  (userinfo was percent-encoded, `%3D` broke the decode).
- `vmess://` chain links are read from the raw link, because URL parsing lower-cases the host and corrupts Base64.
- Invalid chain links now produce a validation error instead of a 500 response.

## Reproducible builds

- `package-lock.json` is no longer git-ignored, and every CI job installs with `npm ci`. Before this, each run
  resolved its own dependency versions, so the same commit could build different `worker.js` files (403,942 B
  locally vs 404,635 B in CI for v5.1.6).
- `scripts/build.js` normalizes line endings of every inlined asset and pins the gzip OS byte, because a
  Windows checkout and a Linux checkout otherwise produce different bytes for the same commit. A local
  Windows build is now byte identical to the CI artifact (404,680 B, compared byte by byte against the published v5.1.7 asset).

## Routing and error handling fixes found by the new end-to-end suite

- `/<securePath>/sub/...` fell through its switch: a subscription tab requested with a client that tab does
  not serve (a typo in the `app` parameter, or `app=clash` on the raw tab) returned the panel settings export
  instead of an error. That export holds the whole KV dataset - the chain proxy link with its credentials,
  DNS servers, clean IPs, Warp endpoints and custom rules - so a guessed secure path plus one wrong query
  parameter disclosed it. Every tab now answers with the fallback page when the client is not supported.
- Every handler is now awaited inside the fetch entry point, so a rejected handler is caught and rendered by
  `renderError` instead of surfacing as a platform error: `try { return promise }` never catches anything.
  The WebSocket branch got the same fix, so a failed handshake returns the intended 400 instead of an
  unhandled rejection.
- `tests/e2e.mjs` drives the real worker entry point over a mocked KV and mocked outbound network: routing,
  password reset, login/session cookie, unauthorized access, settings save plus the Cloudflare re-deploy call,
  DoH, qrcode, proxy-ip, the websocket guard and every subscription tab. 61 checks, no network needed, and it
  runs in CI inside the build job.

## Deprecation warnings: what is intentionally kept

New Xray cores print these warnings. They are warnings, not errors, and each one is kept on purpose:

- **WebSocket transport** (`migrate to XHTTP H2 & H3`): the Worker only implements the WebSocket protocol, and a
  Cloudflare Worker cannot answer the raw HTTP upgrade / stream that Xray xhttp expects. The client configs
  cannot be switched to xhttp until the Worker implements it, so ws stays.
- **`blackhole` outbound** (`migrate to freedom with a blocking firewall rule`): the `sockopt.firewall` field does
  not exist in Xray 25.x / 26.0 - 26.2, and an unknown field is ignored, so migrating would silently stop blocking
  ads, malware and blocked rules on older cores. `blackhole` still works everywhere.
- **Trojan** (`migrate to VLESS`): still fully supported by the Worker, and old subscriptions keep using it.
  If you want it gone, uncheck Trojan in the panel Protocol settings and update your subscriptions.
- **`freedom.domainStrategy` / legacy `mux`**: both are emitted together with their new form, because older cores
  do not understand the new one. Xray migrates or ignores them; the warning is cosmetic.
- **`geosite:malware` / `phishing` / `cryptominers`**: a routing rule can only use a category that exists in the
  geodata files of the client, and a missing one aborts config loading completely
  (`illegal domain rule: geosite:malware > failed to check code MALWARE from geosite.dat`). Tested with Xray
  26.12.31 against both its own geodata and the current v2rayN geodata: neither contains `malware`, `phishing` or
  `cryptominers` anymore; the `geoip:malware` / `geoip:phishing` equivalents are missing from both files as well,
  so there is no drop in replacement category. The three switches stay off by default and only emit those rules when you enable them; the panel
  now says so in the tooltip of each switch. Leave them off unless your own geo data files provide the categories.

# 🎉 BPB Next Generation

This version can only be deployed using [ONE-CLICK online BPB Wizard](https://wizard.bpb-panel.workers.dev) and you can UPDATE and DELETE your panel from panel itself!
Please note that the wizard worker gets deployed only from [Wizard Github repository](https://github.com/bia-pain-bache/BPB-Wizard/tree/dev) directly for your safety.
Wizard gives you a PRIVATE LINK after first installation and this link is a ONE-CLICK wizard.
Also manual deployment and BPB Wizard client deployments do not work on this release.

## 💡 Improvements

- An admin dashboard is added to panel in order to monitor your request usage, UPDATE panel to the latest version, permanently DELETE panel, reset password and set Telegram Bot.
- UPDATE panel checks latest releases in background and gets enabled whenever there's a new stable release.
- Telegram Bot is now implemented, you can get subscriptions, single configs and monitor your account request usage. It also warns about usage by passing 80% threshold, PR #1313
- Now you can add Custom Domain to your panel from `Common` settings, dashboard setup is no longer needed. Also Custom Domain configs will be merged into your subscriptions with `D` tag so you don't need to login panel with domain and get another subscription.
- All fixed variables like `VLESS UUID`, `Trojan Password`, `Subscription - Panel path`, `DoH URL`, `Proxy IPs`, `Nat64 Prefixes`, `Fallback` domain... can now be updated from panel. There's no Environment Variables in your Cloudflare dashboard anymore.

> [!TIP]
> BPB is not using Cloudflare D1 for this fixed variables due to D1 delay overhead and another infrastrucure inconsistencies. All of them are hardcoded into script.

- Panel login now requires your `Cloudflare Email` as username. This will address security concerns like #1348
- All Panel, Subscriptions and related URLs are ceiled by a compulsory `SECURE PATH` to maintain more security.

> [!CAUTION]
> You cannot reach your panel by just adding /panel to your worker domain anymore. The new entry is like https://xxxx.workers.dev/SECURE_PATH/panel, which the path is a random generated secure path by wizard. You can change it in panel later if you wish, panel will redirect you to new URL.
> So please don't forget to save your panel URL after online wizard finished the job.

- `Underlying DoH` is added to common settings which is used as your panel `DNS over HTTPS` underlying server.
- `Fallback` behaviour is now throwing 404 by default. You can set `Fallback Domain` in Common settings section.
- single `Proxy IP test` is added to related page.
- Updating panel settings from a Remote BPB Panel and sharing settings is added in addition to existing File import and export. You can share or get all of settings except `VLESS UUID`, `Trojan Pass`, `Panel Path` and `Custom Domain` with some another BPB user.
- Updated Clash, Amnezia Warp Pro settings. This may help connection on some ISPs.
- Chain Proxy now supports `Xhttp` and `VLESS Encryption` for Xray and Clash cores.
- Made Warp `Reserved bytes` optional. Some ISPs flagged reserved bytes.
- Optimized Warp Pro noise generation for Xray core.
- The Panel UI has been improved a lot and removed dark/light mode.
- `Supported Clients` section added to Panel and Telegram including download latest version from sources.
- Solid Data validations execute in backend from now on.
- Implemented Toasts and message boxes instead of alerts in panel.
- The whole project is restructured for maintainability purposes.
- Updated default Warp accounts.
- Fixed Typos in doc #1349
- Fixed HTML embedings in script #1344
- And lots of another subtle bug fixes and improvements...

## 💡 Changes since 5.0.0

- API Token has been changed and v5.0.0 Private Links and old tokens won't work on this.
- Added `Import - Export` section to panel with ability to update settings from another BPB panels #1329
- Added `Xhttp` transport and `VLESS Encryption` support to Chain Proxies for Xray and Clash.
- Updated `Amnezia` H1-H4 params #1353
- Made Warp `Reserved bytes` optional #1236
- Resetting Telegram webhook after changing panel path.
- Changed panel update check endpoint.
- Panel UI improvement, added `Supported Clients` section to Panel and Telegram with download links.
- Encapsulated worker domain and Custom Domain configs into separate URL tests #1359
- Implemented built-in QR code generation for Telegram and panel.
- Renamed configs filenames and sync Telegram and panel downloads.
- Fixed sing-box qrcode and subscriptions.
- Fixed Trojan password validation.
- Fixed Chain Proxy validation #1352
- Fixed missing sing-box Upstream Proxy #1354
- Some other bug fixes.

First time contributors: @javadSharifi @gbcwror @doublepleat

![GitHub Downloads (specific asset, specific tag)](https://img.shields.io/github/downloads/bia-pain-bache/BPB-Worker-Panel/v5.1.1/worker.js)

> [!CAUTION]
> Please update whatever client you use, specially these ones:

|       Client        | Minimum version |  Fragment support  |  Warp Pro support  |
| :-----------------: | :-------------: | :----------------: | :----------------: |
|     **v2rayNG**     |      2.2.3      | :heavy_check_mark: | :heavy_check_mark: |
|     **MahsaNG**     |       16        | :heavy_check_mark: | :heavy_check_mark: |
|     **v2rayN**      |     7.22.5      | :heavy_check_mark: | :heavy_check_mark: |
|    **Sing-box**     |     1.12.0      | :heavy_check_mark: |        :x:         |
|    **Streisand**    |     1.6.71      | :heavy_check_mark: | :heavy_check_mark: |

---

## 💡 Other tips

> [!CAUTION]
> You have to enable `Hev TUN feature` in v2rayNG in order to connect properly, Xray native Tun is useless right now.

> [!NOTE]
> These days Fragment on some ISPs stopped working in Iran, you can change `Fragment packet` to `1-1` instead of `tlshello` and test, also you can try to change `Fragment mode` to bypass Iran firewall.
