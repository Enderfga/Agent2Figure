/**
 * Group membership declared by the source an Agent2Figure SVG carries.
 *
 * A frameless container (a row, column or group drawn without a frame) leaves no outline in the
 * SVG: the compiler emits no element for it, or only its title, and attaches the edges that end on
 * it to the ink of one of its members. Which nodes those are is said only by the FigureSpec the
 * compiler embeds (`<metadata id="a2f-source">`, gzip + base64 JSON). The auditor reads the
 * container tree from it — never positions or sizes, which it measures from the drawing.
 */
import { gunzipSync } from 'node:zlib';
import { expandFigureSpec } from '../spec/expand.js';
import { textContent, type XmlElement } from './svg-dom.js';

/** Largest embedded source the auditor decodes (a real spec is a few kB). */
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
/** Deepest container nesting read from the source (real figures nest a handful of levels). */
const MAX_DEPTH = 64;

/** Whether node or container `id` belongs to container `group`, as the embedded source declares. */
export type MembershipTest = (group: string, id: string) => boolean;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * The membership test of the source spec embedded in `byId`'s document, or null when the SVG
 * carries none or it cannot be read. A container's members are the ids anywhere below it; a
 * component instance (`"use"`) below it also brings every id its expansion produces, which the
 * compiler prefixes with the instance id (`enc1.attn`).
 */
export function declaredMembership(byId: Map<string, XmlElement>): MembershipTest | null {
  const meta = byId.get('a2f-source');
  if (!meta || meta.name !== 'metadata') return null;
  const encoding = meta.attrs['data-a2f-encoding'];
  if (encoding !== undefined && encoding !== 'gzip+base64') return null;
  let spec: unknown;
  try {
    const bytes = Buffer.from(textContent(meta).replace(/\s+/g, ''), 'base64');
    const json = gunzipSync(bytes, { maxOutputLength: MAX_SOURCE_BYTES }).toString('utf-8');
    spec = JSON.parse(json);
    // The cases of a variants node exist only once it is written out
    if (/"kind"\s*:\s*"variants"/.test(json)) spec = expandFigureSpec(spec).value;
  } catch {
    return null;
  }
  if (!isRecord(spec) || !isRecord(spec.root)) return null;

  /** Ids below each container id, and the component instances below it (their ids are prefixes). */
  const below = new Map<string, { ids: Set<string>; instances: string[] }>();
  // iterative walk: the source is untrusted input, its nesting must not exhaust the stack
  const stack: Array<{ node: Record<string, unknown>; ancestors: string[] }> = [{ node: spec.root, ancestors: [] }];
  while (stack.length > 0) {
    const { node, ancestors } = stack.pop()!;
    const id = typeof node.id === 'string' ? node.id : null;
    if (id !== null) {
      for (const a of ancestors) {
        const entry = below.get(a)!;
        entry.ids.add(id);
        if (typeof node.use === 'string') entry.instances.push(id);
      }
    }
    const children = Array.isArray(node.children) ? node.children : null;
    if (id !== null && (children || typeof node.use === 'string') && !below.has(id)) {
      below.set(id, { ids: new Set(), instances: typeof node.use === 'string' ? [id] : [] });
    }
    if (!children || ancestors.length >= MAX_DEPTH) continue;
    const next = id !== null ? [...ancestors, id] : ancestors;
    for (const c of children) if (isRecord(c)) stack.push({ node: c, ancestors: next });
  }
  return (group, id) => {
    const entry = below.get(group);
    if (!entry) return false;
    return entry.ids.has(id) || entry.instances.some((inst) => id.startsWith(`${inst}.`));
  };
}
