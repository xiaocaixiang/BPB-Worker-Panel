import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { join, dirname as pathDirname } from 'path';
import { fileURLToPath } from 'url';
import { build } from 'esbuild';
import { globSync } from 'glob';
import { minify as jsMinify } from 'terser';
import { minify as htmlMinify } from 'html-minifier';
import pkg from '../package.json' with { type: 'json' };
import { gzipSync } from 'zlib';

// The build has to produce the same bytes on every machine, but a git checkout differs in line
// endings and zlib records the build OS inside every gzip header.
const LF = (text) => text.replaceAll(String.fromCharCode(13, 10), String.fromCharCode(10));

function gzipStable(data) {
    const gz = gzipSync(data, { level: 9 });
    gz[9] = 3; // the gzip OS byte, pinned to Unix
    return gz;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = pathDirname(__filename);

const ASSET_PATH = join(__dirname, '../src/assets');
const DIST_PATH = join(__dirname, '../dist/');

const green = '\x1b[32m';
const red = '\x1b[31m';
const reset = '\x1b[0m';

const success = `${green}✔${reset}`;
const failure = `${red}✗${reset}`;

async function processHtmlPages() {
    const indexFiles = globSync('**/index.html', { cwd: ASSET_PATH });
    const result = {};

    for (const relativeIndexPath of indexFiles) {
        const dir = pathDirname(relativeIndexPath);
        const base = (file) => join(ASSET_PATH, dir, file);

        const indexHtml = LF(readFileSync(base('index.html'), 'utf8'));
        let html = indexHtml.replaceAll('__VERSION__', pkg.version);

        if (dir !== 'error') {
            const css = LF(readFileSync(base('style.css'), 'utf8'));

            const script = LF(readFileSync(base('script.js'), 'utf8'));
            const { code } = await jsMinify(script);

            // The replacements have to be functions. As strings, String.replace expands the
            // "$&" pattern, and the panel script really does contain one: the Trojan password
            // charset "...!@$&*_-+;:,.". Every bundle from BPB v5.0.0 up to v5.2.0 therefore shipped a
            // corrupted charset whose "random" passwords could contain a space.
            html = html
                .replace('/* CSS_PLACEHOLDER */', () => css)
                .replace('/* JS_PLACEHOLDER */', () => code);
        }

        const minifiedHtml = htmlMinify(html, {
            collapseWhitespace: true,
            removeAttributeQuotes: true,
            minifyCSS: true
        });

        // A surviving placeholder means a "$" pattern inside the CSS or the script was expanded
        // into the placeholder itself, which corrupts the bundle instead of filling it in.
        for (const token of ['CSS_PLACEHOLDER', 'JS_PLACEHOLDER']) {
            if (minifiedHtml.includes(token)) {
                throw new Error(`${dir}/index.html still contains ${token} after bundling`);
            }
        }

        const compressed = gzipStable(minifiedHtml);
        result[dir] = compressed.toString('base64');
    }

    console.log(`${success} Assets bundled successfuly!`);
    return result;
}

async function buildWorker() {
    const htmls = await processHtmlPages();
    const faviconBase64 = readFileSync('./src/assets/favicon.ico').toString('base64');

    const bundled = await build({
        entryPoints: [join(__dirname, '../src/worker.ts')],
        bundle: true,
        format: 'esm',
        write: false,
        external: [
            'cloudflare:sockets',
            'node:crypto'
        ],
        platform: 'browser',
        target: 'esnext',
        loader: { '.ts': 'ts' },
        define: { VERSION: `"${pkg.version}"` }
    });

    console.log(`${success} Worker built successfuly!`);

    const { code: script } = await jsMinify(LF(bundled.outputFiles[0].text), {
        module: true,
        output: {
            comments: false
        },
        compress: {
            dead_code: false,
            unused: false
        }
    });

    console.log(`${success} Worker minified successfuly!`);

    const base64Gzip = gzipStable(script).toString("base64");

    const embededContents = {
        SOURCE_CONTENT: base64Gzip,
        PANEL_HTML_CONTENT: htmls['panel'],
        LOGIN_HTML_CONTENT: htmls['login'],
        ERROR_HTML_CONTENT: htmls['error'],
        PROXY_IP_HTML_CONTENT: htmls['proxy-ip'],
        ICON_CONTENT: faviconBase64
    };

    const worker = `Object.assign(globalThis, ${JSON.stringify(embededContents)});${script}`;

    mkdirSync(DIST_PATH, { recursive: true });
    writeFileSync('./dist/worker.js', worker, 'utf8');

    console.log(`${success} Done!`);
}

buildWorker().catch(err => {
    console.error(`${failure} Build failed:`, err);
    process.exit(1);
});

