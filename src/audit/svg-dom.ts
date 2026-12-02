/**
 * A small, dependency-free XML parser for SVG documents.
 *
 * The auditor needs a real element tree (nesting, inherited styles, transforms, `<use>` references),
 * not regex matches over the serialized text: a regex body match stops at the first nested `</g>`
 * and silently drops everything after it. This parser handles the XML that SVG exporters actually
 * write (matplotlib, Inkscape, draw.io, Illustrator, browsers): the XML declaration, DOCTYPE with an
 * internal subset and its `<!ENTITY>` declarations, comments, CDATA sections, processing
 * instructions, namespace prefixes and character/entity references. It is strict about structure:
 * mismatched or unclosed tags and content outside the root element are reported as errors, so a
 * truncated or non-XML file never audits as an empty but valid figure.
 */

export interface XmlElement {
  type: 'element';
  /** Tag name with any namespace prefix removed (`svg:rect` → `rect`). */
  name: string;
  /** Attribute values with entity references decoded. Prefixed names keep their prefix (`xlink:href`). */
  attrs: Record<string, string>;
  children: XmlNode[];
  parent: XmlElement | null;
  /** Document order index, unique per element. */
  order: number;
}

export interface XmlText {
  type: 'text';
  text: string;
  parent: XmlElement;
}

export type XmlNode = XmlElement | XmlText;

export interface XmlParseResult {
  root: XmlElement | null;
  error?: string;
  /** The document exceeds a size limit of the parser (entity expansion), rather than being malformed. */
  tooLarge?: boolean;
  /** Every element by its `id` attribute (first one wins). */
  byId: Map<string, XmlElement>;
}

const PREDEFINED_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * How many characters the internal-subset entities of one document may expand to in total. Nested
 * entities multiply (`<!ENTITY b "&a;&a;…">`), so a few hundred bytes can stand for gigabytes of
 * text; the budget stops that while leaving room for every real use (namespace URIs, repeated
 * style strings): at least 1 M characters, or 10 × the document's own length.
 */
export function entityExpansionBudget(srcLength: number): number {
  return Math.max(1_000_000, 10 * srcLength);
}

class EntityBudgetExceeded extends Error {}

function decodeEntities(s: string, custom: Map<string, string>, budget: { left: number }, depth = 0): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z_][\w.-]*);/g, (whole, ref: string) => {
    if (ref.startsWith('#x')) {
      const cp = parseInt(ref.slice(2), 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    if (ref.startsWith('#')) {
      const cp = parseInt(ref.slice(1), 10);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : whole;
    }
    if (ref in PREDEFINED_ENTITIES) return PREDEFINED_ENTITIES[ref];
    const v = custom.get(ref);
    if (v === undefined || depth >= 4) return whole;
    const out = decodeEntities(v, custom, budget, depth + 1);
    budget.left -= out.length;
    if (budget.left < 0) throw new EntityBudgetExceeded();
    return out;
  });
}

function localName(qname: string): string {
  const i = qname.indexOf(':');
  return i >= 0 ? qname.slice(i + 1) : qname;
}

function lineCol(src: string, pos: number): string {
  let line = 1;
  let col = 1;
  for (let i = 0; i < pos && i < src.length; i++) {
    if (src.charCodeAt(i) === 10) {
      line++;
      col = 1;
    } else {
      col++;
    }
  }
  return `line ${line}, column ${col}`;
}

/**
 * Parses `src` into an element tree. Never throws: structural problems are returned in `error`, and a
 * document whose entities expand past {@link entityExpansionBudget} is refused with `tooLarge`.
 */
export function parseXml(src: string): XmlParseResult {
  const limit = entityExpansionBudget(src.length);
  try {
    return parseXmlWithin(src, { left: limit });
  } catch (e) {
    if (!(e instanceof EntityBudgetExceeded)) throw e;
    return {
      root: null,
      tooLarge: true,
      error: `Its entity references expand to more than ${limit.toLocaleString('en-US')} characters (nested <!ENTITY> declarations)`,
      byId: new Map(),
    };
  }
}

function parseXmlWithin(src: string, budget: { left: number }): XmlParseResult {
  const byId = new Map<string, XmlElement>();
  const entities = new Map<string, string>();
  let pos = 0;
  const n = src.length;
  if (src.charCodeAt(0) === 0xfeff) pos = 1;

  let root: XmlElement | null = null;
  const stack: XmlElement[] = [];
  let order = 0;

  const fail = (msg: string, at: number): XmlParseResult => ({ root: null, error: `${msg} at ${lineCol(src, at)}`, byId });

  while (pos < n) {
    const lt = src.indexOf('<', pos);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > pos) {
      const raw = src.slice(pos, textEnd);
      if (stack.length > 0) {
        const parent = stack[stack.length - 1];
        parent.children.push({ type: 'text', text: decodeEntities(raw, entities, budget), parent });
      } else if (raw.trim().length > 0) {
        return fail(root ? 'Content after the root element' : 'Text before the root element', pos);
      }
    }
    if (lt < 0) break;
    pos = lt;

    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      if (end < 0) return fail('Unterminated comment', pos);
      pos = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      if (end < 0) return fail('Unterminated CDATA section', pos);
      if (stack.length === 0) return fail('CDATA outside the root element', pos);
      const parent = stack[stack.length - 1];
      parent.children.push({ type: 'text', text: src.slice(pos + 9, end), parent });
      pos = end + 3;
      continue;
    }
    if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2);
      if (end < 0) return fail('Unterminated processing instruction', pos);
      pos = end + 2;
      continue;
    }
    if (src.startsWith('<!', pos)) {
      // DOCTYPE (possibly with an internal subset) or another declaration
      let i = pos + 2;
      let bracket = 0;
      let quote = '';
      for (; i < n; i++) {
        const c = src[i];
        if (quote) {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '[') {
          bracket++;
        } else if (c === ']') {
          bracket--;
        } else if (c === '>' && bracket <= 0) {
          break;
        }
      }
      if (i >= n) return fail('Unterminated declaration', pos);
      const decl = src.slice(pos, i + 1);
      const entRe = /<!ENTITY\s+([A-Za-z_][\w.-]*)\s+(?:"([^"]*)"|'([^']*)')\s*>/g;
      let em: RegExpExecArray | null;
      while ((em = entRe.exec(decl)) !== null) {
        if (!entities.has(em[1])) entities.set(em[1], em[2] ?? em[3] ?? '');
      }
      pos = i + 1;
      continue;
    }
    if (src.startsWith('</', pos)) {
      const end = src.indexOf('>', pos + 2);
      if (end < 0) return fail('Unterminated closing tag', pos);
      const name = src.slice(pos + 2, end).trim();
      const top = stack.pop();
      if (!top) return fail(`Unexpected closing tag </${name}>`, pos);
      if (localName(name) !== top.name) return fail(`Closing tag </${name}> does not match <${top.name}>`, pos);
      pos = end + 1;
      continue;
    }

    // Start tag
    let i = pos + 1;
    const nameStart = i;
    while (i < n && !/[\s/>]/.test(src[i])) i++;
    const qname = src.slice(nameStart, i);
    if (!qname || !/^[A-Za-z_:][\w.:-]*$/.test(qname)) return fail('Malformed tag', pos);
    const attrs: Record<string, string> = {};
    let selfClosing = false;
    for (;;) {
      while (i < n && /\s/.test(src[i])) i++;
      if (i >= n) return fail(`Unterminated start tag <${qname}>`, pos);
      if (src[i] === '>') {
        i++;
        break;
      }
      if (src[i] === '/' && src[i + 1] === '>') {
        selfClosing = true;
        i += 2;
        break;
      }
      const an0 = i;
      while (i < n && !/[\s=/>]/.test(src[i])) i++;
      const an = src.slice(an0, i);
      if (!an) return fail(`Malformed attribute in <${qname}>`, i);
      while (i < n && /\s/.test(src[i])) i++;
      if (src[i] !== '=') return fail(`Attribute "${an}" in <${qname}> has no value`, i);
      i++;
      while (i < n && /\s/.test(src[i])) i++;
      const q = src[i];
      if (q !== '"' && q !== "'") return fail(`Unquoted value for attribute "${an}" in <${qname}>`, i);
      const vEnd = src.indexOf(q, i + 1);
      if (vEnd < 0) return fail(`Unterminated value for attribute "${an}"`, i);
      if (!(an in attrs)) attrs[an] = decodeEntities(src.slice(i + 1, vEnd), entities, budget);
      i = vEnd + 1;
    }
    const parent = stack.length > 0 ? stack[stack.length - 1] : null;
    if (!parent && root) return fail('More than one root element', pos);
    const el: XmlElement = { type: 'element', name: localName(qname), attrs, children: [], parent, order: order++ };
    if (parent) parent.children.push(el);
    else root = el;
    const id = attrs.id;
    if (id && !byId.has(id)) byId.set(id, el);
    if (!selfClosing) stack.push(el);
    pos = i;
  }

  if (stack.length > 0) return fail(`Unclosed element <${stack[stack.length - 1].name}>`, n);
  if (!root) return { root: null, error: 'No XML element found', byId };
  return { root, byId };
}

/** Concatenated text content of an element and its descendants. */
export function textContent(el: XmlElement): string {
  let out = '';
  for (const c of el.children) {
    out += c.type === 'text' ? c.text : textContent(c);
  }
  return out;
}

/** Whitespace-separated class names of an element. */
export function classList(el: XmlElement): string[] {
  const c = el.attrs.class;
  return c ? c.split(/\s+/).filter(Boolean) : [];
}

export function hasClass(el: XmlElement, cls: string): boolean {
  return classList(el).includes(cls);
}
