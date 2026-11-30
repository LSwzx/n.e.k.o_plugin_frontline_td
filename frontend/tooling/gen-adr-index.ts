import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

export const GENERATED_HEADER = '<!-- 自动生成，勿手改：npm run gen:index -->';
const ADR_NAME_RE = /^(\d{4})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/;
const ADR_H1_RE = /^# (\d{4})\. (.+)$/;
const ADR_STATUS_RE = /^- 状态：(已采纳|待定|已废弃|已取代（见 \d{4}）)$/;
const ADR_DATE_RE = /^- 日期：(\d{4}-\d{2}-\d{2})$/;
const GITHUB_ID = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})';
const ADR_DECIDERS_RE = new RegExp(`^- 决策者：(${GITHUB_ID}(?:, ${GITHUB_ID})*)$`);
const ADR_BATCH_RE = /^- 批次：(.+)$/;
const ADR_DOMAIN_LINE_RE = /^- 领域：(.+)$/;
// Optional header line marking that this ADR partially supersedes an
// older one (one line per superseded ADR; the note is free text inside
// full-width parens). Old ADRs are never edited — the index derives
// the supersession note from this line.
const ADR_PARTIAL_RE = /^- 部分取代：(\d{4})（(.+)）$/;
// Required header line: implementation status (ADR 0044). 已实现 may
// carry an optional （注：…）; 部分/未实现 must carry a concrete （缺：…）.
const ADR_IMPL_RE = /^- 实现：(已实现|部分|未实现)(?:（(缺|注)：(.+)）)?$/;
const REQUIRED_SECTIONS = ['## 背景', '## 决策', '## 后果'];

export const ADR_DOMAINS = [
  '工程',
  '架构',
  '模拟',
  '地形',
  '战斗',
  '建造',
  '物流',
  '内容',
  'UI',
] as const;

interface AdrPartialSupersession {
  number: string;
  note: string;
}

interface AdrImplementation {
  value: '已实现' | '部分' | '未实现';
  // 缺：… for 部分/未实现, 注：… for 已实现, '' when absent.
  note: string;
}

export interface AdrEntry {
  number: string;
  title: string;
  status: string;
  implementation: AdrImplementation;
  date: string;
  deciders: string;
  batch: string;
  domain: string;
  fileName: string;
  partialSupersedes: AdrPartialSupersession[];
}

interface AdrScanResult {
  entries: AdrEntry[];
  errors: string[];
}

/** Parse and validate all ADR files under adrDir. */
export function scanAdrs(adrDir: string): AdrScanResult {
  const errors: string[] = [];
  const fileNames = readdirSync(adrDir)
    .filter((name) => name.endsWith('.md'))
    .sort();

  const entries: AdrEntry[] = [];
  const numbers = new Set<string>();
  for (const fileName of fileNames) {
    const match = ADR_NAME_RE.exec(fileName);
    if (match === null) {
      errors.push(`${fileName}: file name must match NNNN-kebab-slug.md`);
      continue;
    }
    const number = match[1] ?? '';
    if (numbers.has(number)) {
      errors.push(`${fileName}: duplicate ADR number ${number}`);
      continue;
    }
    numbers.add(number);

    const text = readFileSync(path.join(adrDir, fileName), 'utf8');
    const lines = text.split(/\r?\n/);
    // Header fields live between the H1 and the first '## ' section;
    // body text that happens to look like a field line is ignored.
    const bodyStart = lines.findIndex((line) => line.startsWith('## '));
    const header = bodyStart === -1 ? lines : lines.slice(0, bodyStart);

    const h1 = ADR_H1_RE.exec(lines[0] ?? '');
    if (h1 === null) {
      errors.push(`${fileName}: first line must be '# ${number}. <title>'`);
      continue;
    }
    const h1Number = h1[1] ?? '';
    const title = h1[2] ?? '';
    if (h1Number !== number) {
      errors.push(`${fileName}: H1 number ${h1Number} does not match file name number ${number}`);
      continue;
    }

    const statusLine = header.map((line) => ADR_STATUS_RE.exec(line)).find((m) => m !== null);
    if (statusLine === undefined) {
      errors.push(`${fileName}: missing '- 状态：' line with a valid status`);
      continue;
    }

    const implLine = header.map((line) => ADR_IMPL_RE.exec(line)).find((m) => m !== null);
    let implementation: AdrImplementation;
    if (implLine === undefined) {
      const present = header.some((line) => line.startsWith('- 实现：'));
      errors.push(
        present
          ? `${fileName}: invalid '实现' value (expected 已实现[（注：…）] / 部分|未实现（缺：…）)`
          : `${fileName}: missing '- 实现：' line`,
      );
      continue;
    }
    const implValue = implLine[1] ?? '';
    const implKind = implLine[2] ?? '';
    const implNote = implLine[3] ?? '';
    if (implValue === '已实现') {
      if (implKind !== '' && implKind !== '注') {
        errors.push(`${fileName}: '实现：已实现' may only carry （注：…）, not （${implKind}：…）`);
        continue;
      }
      implementation = { value: '已实现', note: implKind === '注' ? implNote : '' };
    } else {
      if (implKind !== '缺' || implNote.trim() === '') {
        errors.push(`${fileName}: '实现：${implValue}' requires a non-empty （缺：…）`);
        continue;
      }
      implementation = { value: implValue as AdrImplementation['value'], note: implNote };
    }

    let headerOk = true;
    const readField = (field: string, strict: RegExp, hint: string): string => {
      const match = header.map((line) => strict.exec(line)).find((m) => m !== null);
      if (match !== undefined) {
        return match[1] ?? '';
      }
      headerOk = false;
      const present = header.some((line) => line.startsWith(`- ${field}：`));
      errors.push(
        present
          ? `${fileName}: invalid '${field}' value (expected ${hint})`
          : `${fileName}: missing '- ${field}：' line`,
      );
      return '';
    };

    const date = readField('日期', ADR_DATE_RE, 'YYYY-MM-DD');
    const deciders = readField('决策者', ADR_DECIDERS_RE, "GitHub IDs separated by ', '");
    const batch = readField('批次', ADR_BATCH_RE, 'a non-empty batch name');
    const domainRaw = readField('领域', ADR_DOMAIN_LINE_RE, `one of ${ADR_DOMAINS.join('/')}`);
    let domain = domainRaw;
    if (domainRaw !== '' && !(ADR_DOMAINS as readonly string[]).includes(domainRaw)) {
      headerOk = false;
      errors.push(
        `${fileName}: invalid '领域' value '${domainRaw}' (expected one of ${ADR_DOMAINS.join('/')})`,
      );
      domain = '';
    }
    if (!headerOk) {
      continue;
    }

    for (const section of REQUIRED_SECTIONS) {
      if (!lines.some((line) => line.trim() === section)) {
        errors.push(`${fileName}: missing required section '${section}'`);
      }
    }

    const partialSupersedes = header
      .map((line) => ADR_PARTIAL_RE.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ number: m[1] ?? '', note: m[2] ?? '' }));

    entries.push({
      number,
      title,
      status: statusLine[1] ?? '',
      implementation,
      date,
      deciders,
      batch,
      domain,
      fileName,
      partialSupersedes,
    });
  }

  // Partial supersession targets must exist and be older (ADR numbers
  // are zero-padded, so lexical order is chronological).
  for (const entry of entries) {
    for (const target of entry.partialSupersedes) {
      if (!numbers.has(target.number)) {
        errors.push(`${entry.fileName}: '部分取代' target ${target.number} does not exist`);
      } else if (target.number >= entry.number) {
        errors.push(`${entry.fileName}: '部分取代' target ${target.number} is not an older ADR`);
      }
    }
  }

  const sorted = [...numbers].sort();
  sorted.forEach((num, index) => {
    const expected = String(index + 1).padStart(4, '0');
    if (num !== expected) {
      errors.push(`ADR numbers must be contiguous from 0001: found ${num}, expected ${expected}`);
    }
  });

  return { entries, errors };
}

const ACTIVE_STATUSES = new Set(['已采纳', '待定']);
const TABLE_HEADER = [
  '| 编号 | 标题 | 状态 | 实现 | 决策者 | 批次 | 日期 |',
  '|---|---|---|---|---|---|---|',
];

function renderRow(entry: AdrEntry, supersededBy: AdrPartialSupersession[]): string {
  const notes = supersededBy.map((s) => `部分被 ${s.number} 取代（${s.note}）`).join('、');
  const status = notes === '' ? entry.status : `${entry.status}；${notes}`;
  const impl =
    entry.implementation.note === ''
      ? entry.implementation.value
      : `${entry.implementation.value}（${entry.implementation.note}）`;
  return (
    `| [${entry.number}](../adr/${entry.fileName}) | ${entry.title} | ${status} | ${impl} | ` +
    `${entry.deciders} | ${entry.batch} | ${entry.date} |`
  );
}

function renderTable(
  entries: AdrEntry[],
  supersededBy: Map<string, AdrPartialSupersession[]>,
): string[] {
  return [
    ...TABLE_HEADER,
    ...entries.map((entry) => renderRow(entry, supersededBy.get(entry.number) ?? [])),
  ];
}

// Invert entry.partialSupersedes into per-ADR supersession notes.
function supersededByMap(entries: AdrEntry[]): Map<string, AdrPartialSupersession[]> {
  const map = new Map<string, AdrPartialSupersession[]>();
  for (const entry of entries) {
    for (const target of entry.partialSupersedes) {
      const list = map.get(target.number) ?? [];
      list.push({ number: entry.number, note: target.note });
      map.set(target.number, list);
    }
  }
  return map;
}

export function renderAdrIndex(entries: AdrEntry[]): string {
  const byNumber = (a: AdrEntry, b: AdrEntry) => a.number.localeCompare(b.number);
  const active = entries.filter((entry) => ACTIVE_STATUSES.has(entry.status)).sort(byNumber);
  const retired = entries.filter((entry) => !ACTIVE_STATUSES.has(entry.status)).sort(byNumber);
  const supersededBy = supersededByMap(entries);

  const out: string[] = [GENERATED_HEADER, '', '# ADR 索引', '', '## 当前有效（按领域）'];
  for (const domain of ADR_DOMAINS) {
    const group = active.filter((entry) => entry.domain === domain);
    if (group.length === 0) {
      continue;
    }
    out.push('', `### ${domain}`, ...renderTable(group, supersededBy));
  }
  if (active.length === 0) {
    out.push('', '无');
  }

  out.push('', '## 已取代 / 已废弃');
  if (retired.length === 0) {
    out.push('', '无');
  } else {
    out.push('', ...renderTable(retired, supersededBy));
  }

  out.push('', '## 批次时间线');
  const batches = new Map<string, AdrEntry[]>();
  for (const entry of [...entries].sort(byNumber)) {
    const group = batches.get(entry.batch) ?? [];
    group.push(entry);
    batches.set(entry.batch, group);
  }
  const orderedBatches = [...batches.values()].sort((a, b) =>
    (a[0]?.number ?? '').localeCompare(b[0]?.number ?? ''),
  );
  for (const group of orderedBatches) {
    const batch = group[0]?.batch ?? '';
    const date = group.map((entry) => entry.date).sort()[0] ?? '';
    out.push('', `### ${batch}（${date}）`);
    for (const entry of group) {
      out.push(`- [${entry.number} ${entry.title}](../adr/${entry.fileName})`);
    }
  }
  if (batches.size === 0) {
    out.push('', '无');
  }

  return [...out, ''].join('\n');
}
