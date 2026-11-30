/**
 * gen-index: regenerate machine-generated index files.
 *
 * Generators are an explicit array:
 *   - docs/generated/adr-index.md (ADR index)
 *   - docs/generated/contracts.md (SimManifest contracts)
 *   - docs/generated/exports.md (public TypeScript export surface)
 *
 * Usage:
 *   node tooling/gen-index.ts           write outputs that are stale
 *   node tooling/gen-index.ts --check   fail (non-zero) if any output is stale
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { GENERATED_HEADER, renderAdrIndex, scanAdrs } from './gen-adr-index.ts';
import { withViteSsr } from './ssr.ts';
import type { SsrLoad } from './ssr.ts';

const FRONTEND_ROOT = path.resolve(import.meta.dirname, '..');
const PLUGIN_ROOT = path.resolve(FRONTEND_ROOT, '..');

// ---------------------------------------------------------------------------
// contracts.md: SimManifest of the real assault sim, rendered as tables.
// ---------------------------------------------------------------------------

interface ManifestLike {
  phases: readonly string[];
  modules: {
    id: string;
    systems: {
      id: string;
      phase: string;
      everyTicks: number;
      offset: number;
      reads: string[];
      emits: string[];
    }[];
    commands: { id: string; emits: string[] }[];
    effects: { id: string; emits: string[] }[];
    channels: string[];
    states: string[];
    inspectors: string[];
    probes: string[];
    modifierDomains: string[];
    unlockDomains: string[];
  }[];
  components: {
    id: string;
    fields: Record<string, string>;
    owner: string | null;
    writer: string | null;
  }[];
  layers: { id: string; type: string; perFaction: boolean; writer: string | null }[];
  messages: { type: string; kind: string; visibility?: string }[];
}

const LIST_SEP = '、';
const EMPTY = '—';

function orEmpty(items: readonly string[]): string {
  return items.length === 0 ? EMPTY : items.map((i) => `\`${i}\``).join(LIST_SEP);
}

// Every defined component must show up in the manifest with an owner:
// a defined-but-unowned component is dead schema (ADR 0047).
export function checkComponentOwnership(
  manifest: ManifestLike,
  registryIds: Iterable<string>,
): string[] {
  const owners = new Map(manifest.components.map((c) => [c.id, c.owner]));
  const errors: string[] = [];
  for (const id of registryIds) {
    if (!owners.has(id)) {
      errors.push(`component '${id}' is defined but does not appear in the manifest`);
    } else if (owners.get(id) === null) {
      errors.push(`component '${id}' is defined but no module owns it`);
    }
  }
  return errors;
}

function renderContracts(manifest: ManifestLike): string {
  const out: string[] = [
    GENERATED_HEADER,
    '',
    '# 模拟契约清单',
    '',
    `阶段顺序：${manifest.phases.join(' → ')}`,
    '',
    '## 模块',
  ];
  for (const module of manifest.modules) {
    out.push('', `### \`${module.id}\``, '');
    if (module.systems.length === 0) {
      out.push('无系统。');
    } else {
      out.push('| 系统 | 阶段 | 每 N tick | 偏移 | 读取 | 发出 |', '|---|---|---|---|---|---|');
      for (const system of module.systems) {
        out.push(
          `| \`${system.id}\` | ${system.phase} | ${system.everyTicks} | ${system.offset} | ` +
            `${orEmpty(system.reads)} | ${orEmpty(system.emits)} |`,
        );
      }
    }
    const list = (label: string, items: readonly string[]): void => {
      if (items.length > 0) {
        out.push('', `- ${label}：${orEmpty(items)}`);
      }
    };
    const listEmitting = (
      label: string,
      items: readonly { id: string; emits: string[] }[],
    ): void => {
      if (items.length > 0) {
        out.push(
          '',
          `- ${label}：${items
            .map(
              (item) =>
                `\`${item.id}\`` +
                (item.emits.length > 0 ? `（发出：${orEmpty(item.emits)}）` : ''),
            )
            .join(LIST_SEP)}`,
        );
      }
    };
    listEmitting('命令', module.commands);
    listEmitting('延迟效果', module.effects);
    list('快照通道', module.channels);
    list('模块状态', module.states);
    list('检查器', module.inspectors);
    list('探针', module.probes);
    list('修饰域', module.modifierDomains);
    list('解锁域', module.unlockDomains);
  }

  out.push('', '## 组件', '', '| 组件 | 字段 | 所属 | 写者 |', '|---|---|---|---|');
  for (const c of manifest.components) {
    const fields = Object.entries(c.fields)
      .map(([name, type]) => `${name}: ${type}`)
      .join(LIST_SEP);
    out.push(
      `| \`${c.id}\` | ${fields === '' ? EMPTY : fields} | ${c.owner ?? EMPTY} | ${c.writer ?? EMPTY} |`,
    );
  }

  out.push('', '## 网格层', '', '| 层 | 类型 | 按阵营 | 写者 |', '|---|---|---|---|');
  for (const l of manifest.layers) {
    out.push(`| \`${l.id}\` | ${l.type} | ${l.perFaction ? '是' : '否'} | ${l.writer ?? EMPTY} |`);
  }

  out.push('', '## 消息', '', '| 类型 | 种类 | 可见性 |', '|---|---|---|');
  for (const m of manifest.messages) {
    out.push(`| \`${m.type}\` | ${m.kind} | ${m.visibility ?? EMPTY} |`);
  }
  return [...out, ''].join('\n');
}

// ---------------------------------------------------------------------------
// exports.md: public surface of every feature/kernel barrel via the TS
// compiler API — names, declaration kinds, first doc-comment line.
// ---------------------------------------------------------------------------

const CALLEE_KINDS: Record<string, string> = {
  defineComponent: 'component def',
  defineEvent: 'event def',
  defineIntent: 'intent def',
  defineCommand: 'command def',
  defineGridLayer: 'layer def',
  defineSnapshotChannel: 'channel def',
  defineStat: 'stat def',
  defineModifier: 'modifier def',
};

function exportKind(decl: ts.Declaration): string {
  if (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl)) {
    return 'function';
  }
  if (ts.isClassDeclaration(decl)) {
    return 'class';
  }
  if (ts.isInterfaceDeclaration(decl)) {
    return 'interface';
  }
  if (ts.isTypeAliasDeclaration(decl)) {
    return 'type';
  }
  if (ts.isEnumDeclaration(decl)) {
    return 'enum';
  }
  if (ts.isModuleDeclaration(decl)) {
    return 'namespace';
  }
  if (ts.isVariableDeclaration(decl)) {
    const init = decl.initializer;
    if (init !== undefined && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
      return 'function';
    }
    if (init !== undefined && ts.isCallExpression(init) && ts.isIdentifier(init.expression)) {
      return CALLEE_KINDS[init.expression.text] ?? 'const';
    }
    return 'const';
  }
  return 'export';
}

// 'e.g.', 'i.e.', 'etc.', 'vs.' end a token, not a sentence.
const SENTENCE_ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'etc.', 'vs.']);

// First sentence of a doc block: cut at '。', or at '.' followed by a
// space / end of text unless it terminates a common abbreviation or sits
// inside parentheses. Otherwise truncate at 140 chars.
function firstSentence(block: string): string {
  let depth = 0;
  for (let i = 0; i < block.length; i += 1) {
    const ch = block[i];
    if (ch === '(' || ch === '（') {
      depth += 1;
    } else if (ch === ')' || ch === '）') {
      depth = Math.max(0, depth - 1);
    }
    if (depth !== 0) {
      continue;
    }
    if (ch === '。') {
      return block.slice(0, i + 1);
    }
    if (ch === '.' && (i + 1 >= block.length || block[i + 1] === ' ')) {
      const token = /[\w.]+$/.exec(block.slice(0, i + 1))?.[0] ?? '';
      if (!SENTENCE_ABBREVIATIONS.has(token)) {
        return block.slice(0, i + 1);
      }
    }
  }
  return block.length > 140 ? `${block.slice(0, 140)}…` : block;
}

function commentLines(range: ts.CommentRange, text: string): string[] {
  const raw = text.slice(range.pos, range.end);
  if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
    return [raw.slice(2)];
  }
  const inner = raw.replace(/^\/\*+/, '').replace(/\*\/$/, '');
  return inner.split(/\r?\n/).map((line) => line.replace(/^\s*\*\s?/, ''));
}

function startsLine(text: string, pos: number): boolean {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*$/.test(text.slice(lineStart, pos));
}

// The comment block immediately adjacent to the declaration's enclosing
// statement (leading comments attach to the VariableStatement, not the
// VariableDeclaration). A blank line ends the block, and a comment that
// does not start its own line is a trailing comment of the previous
// statement — neither counts. Supports '//' runs and '/* */'/'/** */'
// blocks; the joined text is cut to its first sentence.
function leadingComment(decl: ts.Declaration): string {
  const node: ts.Node = ts.isVariableDeclaration(decl) ? decl.parent.parent : decl;
  const text = decl.getSourceFile().getFullText();
  const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
  const block: ts.CommentRange[] = [];
  let end = node.getStart();
  for (let i = ranges.length - 1; i >= 0; i -= 1) {
    const range = ranges[i];
    if (range === undefined) {
      break;
    }
    if (/\n\s*\n/.test(text.slice(range.end, end)) || !startsLine(text, range.pos)) {
      break;
    }
    block.unshift(range);
    end = range.pos;
  }
  const joined = block
    .flatMap((r) => commentLines(r, text))
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ');
  return firstSentence(joined).replace(/\|/g, '\\|');
}

const CLIENT_SURFACE_FILES = [
  'src/ui/kit/index.ts',
  'src/ui/hud-panels.ts',
  'src/ui/inspector/index.ts',
  'src/ui/minimap/index.tsx',
  'src/render/scene.ts',
  'src/client/contributions.ts',
  'src/client/canvas-input.ts',
];

function subdirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function addIfExists(files: Set<string>, candidates: readonly string[]): void {
  for (const candidate of candidates) {
    if (existsSync(path.join(FRONTEND_ROOT, candidate))) files.add(candidate);
  }
}

export function exportSurfaceFiles(): string[] {
  const files = new Set<string>([
    'src/core/index.ts',
    'src/kernel/index.ts',
    'src/content/index.ts',
    'src/protocol/index.ts',
    'src/testing/index.ts',
  ]);
  addIfExists(files, CLIENT_SURFACE_FILES);
  for (const feature of subdirs(path.join(FRONTEND_ROOT, 'src', 'features'))) {
    addIfExists(files, [
      `src/features/${feature}/protocol.ts`,
      `src/features/${feature}/content.ts`,
      ...['sim', 'rules', 'render', 'ui'].flatMap((sub) => [
        `src/features/${feature}/${sub}/index.ts`,
        `src/features/${feature}/${sub}/index.tsx`,
      ]),
    ]);
  }
  for (const mode of subdirs(path.join(FRONTEND_ROOT, 'src', 'modes'))) {
    addIfExists(files, [
      `src/modes/${mode}/index.ts`,
      `src/modes/${mode}/index.tsx`,
      `src/modes/${mode}/protocol.ts`,
      `src/modes/${mode}/ui/index.ts`,
      `src/modes/${mode}/ui/index.tsx`,
    ]);
  }
  return [...files].sort();
}

export function renderExports(
  files: readonly string[],
  frontendRoot: string = FRONTEND_ROOT,
): string {
  const program = ts.createProgram(
    files.map((f) => path.join(frontendRoot, f)),
    {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      jsx: ts.JsxEmit.ReactJSX,
      types: [],
    },
  );
  const checker = program.getTypeChecker();
  const out: string[] = [GENERATED_HEADER, '', '# 公共导出清单'];
  for (const rel of files) {
    const source = program.getSourceFile(path.join(frontendRoot, rel));
    const symbol = source !== undefined ? checker.getSymbolAtLocation(source) : undefined;
    if (source === undefined || symbol === undefined) {
      continue;
    }
    out.push('', `## ${rel}`, '', '| 名称 | 种类 | 说明 |', '|---|---|---|');
    const rows = checker
      .getExportsOfModule(symbol)
      .map((exported) => {
        const resolved =
          (exported.flags & ts.SymbolFlags.Alias) !== 0
            ? checker.getAliasedSymbol(exported)
            : exported;
        const decl = resolved.declarations?.[0];
        return {
          name: exported.name,
          kind: decl !== undefined ? exportKind(decl) : 'export',
          comment: decl !== undefined ? leadingComment(decl) : '',
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind));
    for (const row of rows) {
      out.push(`| \`${row.name}\` | ${row.kind} | ${row.comment} |`);
    }
  }
  return [...out, ''].join('\n');
}

interface Generator {
  name: string;
  outputPath: string;
  generate: () =>
    { content: string; errors: string[] } | Promise<{ content: string; errors: string[] }>;
}

const GENERATORS: Generator[] = [
  {
    name: 'adr-index',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'adr-index.md'),
    generate: () => {
      const result = scanAdrs(path.join(PLUGIN_ROOT, 'docs', 'adr'));
      return { content: renderAdrIndex(result.entries), errors: result.errors };
    },
  },
  {
    name: 'contracts',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'contracts.md'),
    generate: async () => {
      const result = await withViteSsr(async (load: SsrLoad) => {
        const assault = (await load('/src/modes/assault/index.ts')) as {
          defaultSetup: (seed: number) => unknown;
        };
        const app = (await load('/src/app/resolve-setup.ts')) as {
          resolveSetup: (
            setup: unknown,
          ) => { sim: { describe(): ManifestLike } } | { error: string };
        };
        const resolved = app.resolveSetup(assault.defaultSetup(1));
        if ('error' in resolved) {
          throw new Error(`resolveSetup(defaultSetup(1)) failed: ${resolved.error}`);
        }
        // Same module instance as the sim: the registry holds every
        // defineComponent the app transitively loaded.
        const kernel = (await load('/src/kernel/components.ts')) as {
          COMPONENT_REGISTRY: Map<string, unknown>;
        };
        const manifest = resolved.sim.describe();
        return {
          content: renderContracts(manifest),
          errors: checkComponentOwnership(manifest, kernel.COMPONENT_REGISTRY.keys()),
        };
      });
      return result;
    },
  },
  {
    name: 'exports',
    outputPath: path.join(PLUGIN_ROOT, 'docs', 'generated', 'exports.md'),
    generate: () => ({ content: renderExports(exportSurfaceFiles()), errors: [] }),
  },
];

async function runGenerators(check: boolean): Promise<number> {
  let failed = false;
  for (const generator of GENERATORS) {
    const { content, errors } = await generator.generate();
    if (errors.length > 0) {
      failed = true;
      console.error(`${generator.name}: validation errors:`);
      for (const error of errors) {
        console.error(`  - ${error}`);
      }
      continue;
    }
    let current: string | null;
    try {
      current = readFileSync(generator.outputPath, 'utf8');
    } catch {
      current = null;
    }
    if (current === content) {
      console.log(`${generator.name}: up to date`);
      continue;
    }
    if (check) {
      failed = true;
      console.error(`${generator.name}: ${generator.outputPath} is stale; run npm run gen:index`);
      continue;
    }
    mkdirSync(path.dirname(generator.outputPath), { recursive: true });
    writeFileSync(generator.outputPath, content);
    console.log(`${generator.name}: wrote ${generator.outputPath}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runGenerators(process.argv.includes('--check')));
}
