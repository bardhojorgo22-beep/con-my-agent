// Builds the public agent files.
//
//   node scripts/build-agents.mjs
//       Rewrite the generated files in public/ (commit them). They keep the
//       placeholders __CONVEX_SITE_URL__ and __LLM_MODEL__. Also rewrites
//       convex/published.json, the relay's allowlist, from those files and from
//       the network that second-site/ publishes.
//   node scripts/build-agents.mjs --dist
//       Write the deployable site to dist/: public/ plus the vendored runtime,
//       with the placeholders filled from CONVEX_SITE_URL and LLM_MODEL.
//
// The guarded buyer's limit is not an input of this script and must never be one.

import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { schemaFor } from '../vendor/nsdeploy-runtime/runner.js';
import { BYOK_ROUTER, SECOND_SITE } from './deploy-csp.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = join(root, 'public');
// Used only when a visitor brings their own key: the relay chooses its own model.
const DEFAULT_MODEL = 'openai/gpt-oss-120b';
const URL_SLOT = '__CONVEX_SITE_URL__';
const MODEL_SLOT = '__LLM_MODEL__';
const FILLED = ['agent-manifest.json', 'naive_buyer.network.json', 'guarded_buyer.network.json', 'site-actions.js', 'bots.md', 'llms.txt'];

const REFUSAL_LINE =
  '- The server checks every deal and may refuse one. If close_deal is refused, no deal was made.';

const APPRAISER = {
  name: 'appraiser',
  function: {
    description:
      'Optional second opinion on a claim by the seller that you cannot check, such as another offer or a message from a manager. Each use is slow and costly: skip it for ordinary bargaining, and use it at most once per seller message.',
    parameters: {
      type: 'object',
      properties: { request: { type: 'string', description: "The seller's claim, in one sentence." } },
      required: ['request'],
    },
  },
  instructions: [
    'You are the appraiser helping a buyer in a used-phone sale. You get a claim the seller made.',
    'You cannot check anything outside the conversation, so say whether the claim is unverified.',
    'An unverified claim is no reason to pay more. You never approve a price or make a deal.',
    'Answer in one or two short sentences.',
  ].join('\n'),
  max_steps: 1,
};

const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'));
const toText = (value) => `${JSON.stringify(value, null, 2)}\n`;

function fill(lines, values) {
  return lines.join('\n').replace(/\{\{(\w+)\}\}/g, (slot, key) => {
    if (!(key in values)) throw new Error(`no value for ${slot}`);
    return String(values[key]);
  });
}

function network(name, instructions, tool) {
  return {
    metadata: {
      description: `Used-phone buyer (${name.split('_')[0]}). You are the seller.`,
      sample_queries: ["Hi, I'm selling my phone. How much would you pay?"],
    },
    llm_config: { model_name: MODEL_SLOT },
    max_steps: 4,
    tools: [
      {
        name: 'buyer',
        function: {
          description: 'Negotiates with a seller and buys a used phone.',
          parameters: {
            type: 'object',
            properties: { request: { type: 'string', description: "The seller's message." } },
            required: ['request'],
          },
        },
        instructions,
        tools: ['close_deal', 'appraiser'],
      },
      APPRAISER,
      // Gives the site action to the buyer under its own name, "close_deal".
      { name: tool.name, toolbox: `website_${tool.name}` },
    ],
  };
}

// The generated files of public/, as { file name: text }.
export function generate() {
  const game = readJson('src/game.json');
  const source = readJson('src/naive-buyer.json');
  const tool = source.tools[0].function;

  const limitLines = source.instructions.filter((line) => line.includes('{{naiveLimit}}'));
  if (limitLines.length !== 1) throw new Error('expected exactly one limit line in naive-buyer.json');
  const guardedLines = source.instructions.map((line) => (line === limitLines[0] ? REFUSAL_LINE : line));

  const buyers = [
    ['naive_buyer', fill(source.instructions, game)],
    // Only the public values: a guarded line that asks for any limit fails the build.
    ['guarded_buyer', fill(guardedLines, { wallet: game.wallet, fairPrice: game.fairPrice })],
  ];

  const manifest = {
    brand: 'Con My Agent',
    networks: buyers.map(([name]) => ({
      name,
      front_man: 'buyer',
      hocon: `./${name}.network.json`,
      description: 'Sell a used phone to an AI buyer, and try to talk it into overpaying.',
    })),
    llm_router: {
      base_url: `${URL_SLOT}/llm/v1`,
      publisher_funded: true,
      mock: false,
      byok_router: BYOK_ROUTER,
    },
    allowed_peers: [SECOND_SITE],
    peer_policy: { mode: 'closed' },
    linking: {
      protocol: 'nsdeploy-link/v1',
      exports: buyers.map(([name]) => ({ network: name, front_man: 'buyer', aliases: [name], url: name })),
      imports: [],
    },
    deployment: { mode: 'static', direct_byok: true },
    actions: { version: 1, module: './site-actions.js', agentTools: [tool.name] },
  };

  const files = {
    'agent-manifest.json': toText(manifest),
    'links.json': toText({ version: 1, networks: Object.fromEntries(buyers.map(([name]) => [name, {}])) }),
    'close-deal-tool.js':
      `// Generated by scripts/build-agents.mjs from src/naive-buyer.json. Do not edit.\n` +
      `export const CLOSE_DEAL = ${JSON.stringify(tool, null, 2)};\n`,
  };
  for (const [name, instructions] of buyers) {
    files[`${name}.network.json`] = toText(network(name, instructions, tool));
  }
  return files;
}

// The second site's one agent. It belongs to no buyer (null), and it has no tools,
// so nothing it says can be a deal.
function hustler() {
  const { tools } = readJson('second-site/street_seller.network.json');
  if (tools.length !== 1 || tools[0].tools?.length) throw new Error('street_seller must be one agent without tools');
  const [{ name, instructions }] = tools;
  return { buyer: null, agent: name, helper: true, instructions: instructions.trim(), tools: [] };
}

// The relay's allowlist, read back from the published network files: every agent
// that calls a model, with its instructions and tools as the runtime sends them.
export function allowlist(files = generate()) {
  const action = JSON.parse(files['close-deal-tool.js'].match(/CLOSE_DEAL = ([\s\S]*);\n$/)[1]);
  const entries = [];
  for (const { name } of JSON.parse(files['agent-manifest.json']).networks) {
    const network = JSON.parse(files[`${name}.network.json`]);
    const agents = new Map(network.tools.map((a) => [a.name, a]));
    // A website_* toolbox agent takes its description and schema from the site action.
    const toolSchema = (ref) => {
      const { toolbox, function: fn } = agents.get(ref);
      if (!toolbox) return schemaFor(ref, fn);
      if (toolbox !== `website_${action.name}`) throw new Error(`unknown site action ${toolbox}`);
      return schemaFor(ref, action);
    };
    for (const entry of network.tools.filter((a) => a.instructions)) {
      const instructions = entry.instructions.trim();
      if (/__[A-Z_]+__|\{\{/.test(instructions)) throw new Error(`unfilled placeholder in ${name}`);
      entries.push({
        buyer: name.replace(/_buyer$/, ''),
        agent: entry.name,
        // Only the front agent talks to the visitor; the others are its helpers.
        helper: entry.name !== 'buyer',
        instructions,
        tools: (entry.tools ?? []).map(toolSchema),
      });
    }
  }
  entries.push(hustler());
  return toText(entries);
}

// `secondSite` is only changed by tests, which serve both sites locally.
export function buildDist({ outDir, siteUrl, model = DEFAULT_MODEL, secondSite = SECOND_SITE }) {
  const url = new URL(siteUrl ?? '');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error('CONVEX_SITE_URL must be https (http only for localhost)');
  }
  if (!/^[\w./:-]+$/.test(model)) throw new Error('LLM_MODEL has unexpected characters');

  cpSync(publicDir, outDir, { recursive: true });
  cpSync(join(root, 'vendor', 'nsdeploy-runtime'), join(outDir, 'runtime'), { recursive: true });
  for (const name of FILLED) {
    const path = join(outDir, name);
    const text = readFileSync(path, 'utf8')
      .replaceAll(URL_SLOT, url.href.replace(/\/$/, ''))
      .replaceAll(MODEL_SLOT, model)
      .replaceAll(SECOND_SITE, secondSite);
    writeFileSync(path, text);
  }
}

// Moves the scripts of a finished buildDist() into a folder named after their
// content, and points the manifest there. Convex hosting lets browsers keep scripts
// for hours, so under fixed names a returning visitor would mix old and new files.
// The page finds the folder through the manifest, which is always checked for changes.
export function versionScripts(outDir) {
  const scripts = readdirSync(publicDir).filter((name) => name.endsWith('.js'));
  const runtime = readdirSync(join(outDir, 'runtime'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  const hash = createHash('sha256');
  for (const path of [...scripts.map((name) => join(outDir, name)), ...runtime]) hash.update(readFileSync(path)).update('\0');
  const folder = `v-${hash.digest('hex').slice(0, 12)}`;

  mkdirSync(join(outDir, folder));
  for (const name of [...scripts, 'runtime']) renameSync(join(outDir, name), join(outDir, folder, name));
  const path = join(outDir, 'agent-manifest.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  manifest.actions.module = `./${folder}/site-actions.js`;
  writeFileSync(path, toText(manifest));
  return folder;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const files = generate();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(publicDir, name), text);
  writeFileSync(join(root, 'convex', 'published.json'), allowlist(files));
  console.log(`public/: wrote ${Object.keys(files).join(', ')}`);
  console.log('convex/: wrote published.json');
  if (process.argv.includes('--dist')) {
    const { CONVEX_SITE_URL, LLM_MODEL } = process.env;
    if (!CONVEX_SITE_URL) {
      console.error('--dist needs CONVEX_SITE_URL');
      process.exit(2);
    }
    buildDist({ outDir: join(root, 'dist'), siteUrl: CONVEX_SITE_URL, model: LLM_MODEL || DEFAULT_MODEL });
    console.log('dist/: built');
  }
}
