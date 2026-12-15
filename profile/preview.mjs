// Local preview of README.md at GitHub's profile width, on its dark background. Run: npm run preview
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT) || 4173;

const renderedAt = async () => String(Math.round((await stat(new URL('README.md', root))).mtimeMs));

async function page() {
  const version = await renderedAt();
  const readme = (await readFile(new URL('README.md', root), 'utf8')).replaceAll('.svg"', `.svg?v=${version}"`);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Profile preview</title>
<style>
body{margin:0;padding:32px 0;background:#0d1117;color:#f0f6fc;font:16px/1.5 system-ui}
article{width:846px;max-width:calc(100% - 32px);margin:auto}
p{margin:0 0 16px}img{max-width:100%;box-sizing:content-box}
</style><article>${readme}</article><script>setInterval(async()=>{const v=await fetch('/version').then(r=>r.text()).catch(()=>'');if(v&&v!=='${version}')location.reload()},2000)</script></html>`;
}

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(await page());
    } else if (pathname === '/version') {
      res.writeHead(200, { 'cache-control': 'no-store' }).end(await renderedAt());
    } else if (/^\/profile\/cards\/[\w-]+\.svg$/.test(pathname)) {
      const svg = await readFile(new URL(`.${pathname}`, root));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' }).end(svg);
    } else {
      res.writeHead(404).end('Not found');
    }
  } catch (err) {
    res.writeHead(500).end(String(err.message));
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
