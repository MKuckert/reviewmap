import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EMPTY_SLOT, embedReport, type EmbeddedReport } from '../src/core/embedded.js';

const template = readFileSync('action/report.html', 'utf8');
const dataIn = (html: string) => JSON.parse(/<script type="application\/json" id="reviewmap-data">(.*?)<\/script>/s.exec(html)![1]!) as EmbeddedReport;

const added = (path: string, ...lines: string[]) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
const nasty = '</script><script>alert(1)</script><!-- $& $1 \u2028';
const oldDiff = added('src/billing/pay.ts', 'export const pay = 1;');
const newDiff = oldDiff + added('src/page.ts', `const s = ${JSON.stringify(nasty)};`);

describe('the map template', () => {
  it('is one file that can’t load or send anything', () => {
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(template)![1]!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toMatch(/https?:|connect-src|unsafe-eval|script-src[^;]*unsafe-inline/);
    const js = /<script type="module">([\s\S]*?)<\/script>/.exec(template)![1]!;
    expect(csp).toContain(`'sha256-${createHash('sha256').update(js).digest('base64')}'`);
    expect(template.replace(js, '')).not.toMatch(/<link|<script[^>]+src=/);
  });

  it('keeps a diff that contains </script> as data', () => {
    const html = embedReport(template, { diff: nasty, config: {}, label: 'x', blocked: [] });
    expect(html.match(/<\/script>/g)).toHaveLength(template.match(/<\/script>/g)!.length);
    expect(dataIn(html).diff).toBe(nasty);
  });

  it('refuses a damaged template', () => {
    expect(() => embedReport(template.replace(EMPTY_SLOT, ''), { diff: '', config: {}, label: '', blocked: [] })).toThrow(/data slot/);
  });
});

/** Runs the built Action on a pull request, against a pretend GitHub API. */
async function runAction(dir: string, env: Record<string, string>, isPrivate = true, repo: { diff?: string; config?: string; files?: Record<string, string> } = {}) {
  const event = join(dir, 'event.json');
  const pull_request = { number: 7, title: 'Add the page', body: 'Adds a page to the app', user: { login: 'dev' }, base: { sha: 'b'.repeat(40), ref: 'main' }, head: { sha: 'c'.repeat(40), ref: 'page' } };
  writeFileSync(event, JSON.stringify({ pull_request, repository: { private: isPrivate, default_branch: 'main' } }));
  let comment = '';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = req.url!;
      const send = (status: number, text: string) => res.writeHead(status).end(text);
      if (url.includes('/contents/.reviewmap.json')) send(200, repo.config ?? '{"watch":{"src/billing/**":"critical"}}');
      else if (url.includes('/contents/')) {
        const [, path, ref] = /\/contents\/(.+)\?ref=(\w+)/.exec(url)!;
        const text = ref === pull_request.head.sha ? repo.files?.[path!] : undefined;
        send(text === undefined ? 404 : 200, text ?? '');
      }
      else if (url.includes('/reviews')) send(200, JSON.stringify([{ commit_id: 'a'.repeat(40), state: 'COMMENTED', user: { login: 'ana', type: 'User' } }]));
      else if (url.includes('/compare/')) send(200, oldDiff);
      else if (url.endsWith('/pulls/7')) send(200, repo.diff ?? newDiff);
      else if (req.method === 'POST' && url.endsWith('/comments')) {
        comment = (JSON.parse(body) as { body: string }).body;
        send(201, '{"id":1}');
      } else send(200, '[]');
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as { port: number };
  const out = await new Promise<{ code: number | null; stdout: string }>((ok) => {
    const p = spawn(process.execPath, [join(process.cwd(), 'action', 'index.mjs')], {
      cwd: dir,
      env: {
        ...process.env, GITHUB_API_URL: `http://127.0.0.1:${port}`, GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'me/app', GITHUB_EVENT_PATH: event,
        GITHUB_RUN_ID: '42', GITHUB_WORKSPACE: dir, GITHUB_STEP_SUMMARY: '', GITHUB_OUTPUT: '', INPUT_TOKEN: 'x', ...env,
      },
    });
    let stdout = '';
    p.stdout.on('data', (c) => (stdout += c));
    p.on('close', (code) => ok({ code, stdout }));
  });
  server.close();
  return { ...out, comment };
}

const inTemp = async (run: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'rm-map-'));
  try {
    await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe('the Action’s map input', () => {
  it('writes the whole map for a private repository and links to the run', () =>
    inTemp(async (dir) => {
      const out = await runAction(dir, { INPUT_MAP: 'out/review-map.html' });
      expect(out.code).toBe(0);
      expect(out.stdout).not.toMatch(/::error::|Couldn't/);
      const data = dataIn(readFileSync(join(dir, 'out', 'review-map.html'), 'utf8'));
      expect(data).toMatchObject({
        diff: newDiff, label: 'me/app#7', url: 'https://github.com/me/app/pull/7', config: { watch: { 'src/billing/**': 'critical' } },
        branches: { base: 'main', head: 'page' }, since: { who: 'ana’s', sha: 'aaaaaaa', files: 1, unchanged: 1 },
      });
      expect(out.comment).toContain("[Full map: review-map.html in this run's artifacts](https://github.com/me/app/actions/runs/42#artifacts)");
      expect(out.comment).toContain('### Since ana’s review');
      expect(out.comment).not.toContain('#/pr/');
    }));

  it('changes nothing when it isn’t set', () =>
    inTemp(async (dir) => {
      const [priv, pub] = [await runAction(dir, {}), await runAction(dir, {}, false)];
      expect(priv.comment).not.toContain('full map');
      expect(pub.comment).toContain('[Open the full map](https://yuvraj-ships.github.io/reviewmap/#/pr/me/app/7)');
      expect(existsSync(join(dir, 'review-map.html'))).toBe(false);
    }));

  it('finds a watched method by reading the file, and takes it along in the map', () =>
    inTemp(async (dir) => {
      const steps = Array.from({ length: 9 }, (_, i) => `    step(${i});`);
      const file = ['export class Orders {', '  refund(id: string) {', ...steps, '  }', '}', ''].join('\n').replace('step(5)', 'step(50)');
      const diff = ['diff --git a/src/orders.ts b/src/orders.ts', '--- a/src/orders.ts', '+++ b/src/orders.ts', '@@ -5,7 +5,7 @@ export class Orders {', '     step(2);', '     step(3);', '     step(4);', '-    step(5);', '+    step(50);', '     step(6);', '     step(7);', '     step(8);', ''].join('\n');
      const config = '{"watch":{"src/orders.ts#Orders.refund":{"level":"critical","note":"Nobody can be refunded twice"}}}';
      const out = await runAction(dir, { INPUT_MAP: 'map.html' }, true, { diff, config, files: { 'src/orders.ts': file } });
      expect(out.comment).toContain('`Orders.refund` changed, and your team watches it (check: Nobody can be refunded twice)');
      expect(dataIn(readFileSync(join(dir, 'map.html'), 'utf8')).watched!.spans).toContainEqual({ rule: 'src/orders.ts#Orders.refund', path: 'src/orders.ts', side: 'new', start: 2, end: 12 });
      // Without the file it isn't guessed, and nothing breaks.
      const unread = await runAction(dir, {}, true, { diff, config });
      expect(unread.code).toBe(0);
      expect(unread.comment).not.toContain('Orders.refund');
    }));

  it('warns and still comments when the file can’t be written', () =>
    inTemp(async (dir) => {
      const out = await runAction(dir, { INPUT_MAP: '.' });
      expect(out.code).toBe(0);
      expect(out.stdout).toContain("::warning::Couldn't write the map");
      expect(out.comment).toContain('### Review Map');
    }));
});
