// Replays recorded styles without inline style markup, which the app's CSP
// (style-src-elem 'self', style-src-attr 'none') blocks inside the replay
// iframe. `extractStyles` strips CSS text and style attributes from the
// recording; `CssomStyles` applies them with constructed stylesheets and
// `style.cssText`, which the CSP allows.
import type { eventWithTime, ReplayPlugin } from 'rrweb'

const FULL_SNAPSHOT = 2
const INCREMENTAL = 3
const MUTATION = 0
const STYLE_SHEET_RULE = 8
const STYLE_DECLARATION = 13
const ELEMENT = 2
const TEXT = 3
const SPLIT_MARKER = '/* rr_split */'
/** Inert, never-rendered stand-in for a recorded `<style>` or stylesheet `<link>`. */
const INERT_TAG = 'template'

/** Style changes carried by one event: CSS text per style node and inline style per element. */
export interface StyleOps {
  /** A full snapshot: forget everything applied before it. */
  reset?: true
  /** [style node id, CSS text, media]. */
  css?: Array<[number, string, string]>
  /** [element id, inline style]. */
  inline?: Array<[number, string]>
}

export type CssomEvent = eventWithTime & { cssom?: StyleOps }

interface SerializedNode {
  type: number
  id: number
  tagName?: string
  attributes?: Record<string, unknown>
  childNodes?: SerializedNode[]
  textContent?: string
  isStyle?: boolean
}

interface AttributeMutation { id: number; attributes: Record<string, unknown> }
interface TextMutation { id: number; value: string | null }
interface AddMutation { parentId: number; node: SerializedNode }

function isStylesheetLink(node: SerializedNode): boolean {
  const attrs = node.attributes ?? {}
  return node.tagName === 'link' && (typeof attrs._cssText === 'string'
    || /\bstylesheet\b/i.test(String(attrs.rel ?? ''))
    || (attrs.rel === 'preload' && attrs.as === 'style'))
}

/** CSS text with rrweb's split markers removed and `@import` rules dropped (constructed sheets reject them). */
export function cleanCss(css: string): string {
  return css.split(SPLIT_MARKER).join('').replace(/@import\s[^;]*;/gi, '')
}

/**
 * Remove inline styling from a recording so nothing style-bearing reaches the
 * replay DOM. Returns new events (the input is left untouched); events that
 * carried styles get a `cssom` field describing them for `CssomStyles`.
 */
export function extractStyles(events: readonly eventWithTime[]): CssomEvent[] {
  // Text children of style nodes, so later text mutations can rebuild the CSS.
  const styleTexts = new Map<number, Map<number, string>>()
  const textParent = new Map<number, number>()
  const styleMedia = new Map<number, string>()

  const cssOf = (styleId: number) => [...(styleTexts.get(styleId)?.values() ?? [])].join('')

  function strip(node: SerializedNode, ops: Required<Pick<StyleOps, 'css' | 'inline'>>, parentStyle?: number): SerializedNode {
    if (node.type === TEXT && parentStyle !== undefined) {
      styleTexts.get(parentStyle)!.set(node.id, node.textContent ?? '')
      textParent.set(node.id, parentStyle)
      return { ...node, textContent: '', isStyle: undefined }
    }
    if (node.type !== ELEMENT) {
      return node.childNodes ? { ...node, childNodes: node.childNodes.map(child => strip(child, ops)) } : node
    }
    const { style, _cssText, ...attributes } = node.attributes ?? {}
    if (node.tagName === 'style' || isStylesheetLink(node)) {
      const texts = styleTexts.get(node.id) ?? new Map<number, string>()
      styleTexts.set(node.id, texts)
      const media = typeof attributes.media === 'string' ? attributes.media : ''
      styleMedia.set(node.id, media)
      const childNodes = (node.childNodes ?? []).map(child => strip(child, ops, node.id))
      if (typeof _cssText === 'string') {
        // rrweb blanks the text children and keeps the rules here, split per child.
        const parts = _cssText.split(SPLIT_MARKER)
        const ids = [...texts.keys()]
        texts.clear()
        if (!ids.length) texts.set(-node.id, _cssText)
        ids.forEach((id, i) => texts.set(id, i === ids.length - 1 ? parts.slice(i).join('') : parts[i] ?? ''))
      }
      ops.css.push([node.id, cleanCss(cssOf(node.id)), media])
      return { ...node, tagName: INERT_TAG, attributes: {}, childNodes }
    }
    if (typeof style === 'string' && style) {
      // rrweb sizes blocked elements with rr_width/rr_height; keep them, since cssText replaces every property.
      const size = ['width', 'height'].map(side => attributes[`rr_${side}`] ? `;${side}:${attributes[`rr_${side}`]}` : '').join('')
      ops.inline.push([node.id, style + size])
    }
    return {
      ...node,
      attributes: _cssText === undefined ? attributes : { ...attributes, _cssText },
      childNodes: node.childNodes?.map(child => strip(child, ops)),
    }
  }

  return events.map(event => {
    if (event.type === FULL_SNAPSHOT) {
      styleTexts.clear()
      textParent.clear()
      styleMedia.clear()
      const ops = { css: [] as Array<[number, string, string]>, inline: [] as Array<[number, string]> }
      const data = event.data as { node: SerializedNode }
      return { ...event, data: { ...data, node: strip(data.node, ops) }, cssom: { reset: true, ...ops } } as CssomEvent
    }
    if (event.type !== INCREMENTAL || (event.data as { source: number }).source !== MUTATION) return event

    const data = event.data as { adds: AddMutation[]; texts: TextMutation[]; attributes: AttributeMutation[] }
    const ops = { css: [] as Array<[number, string, string]>, inline: [] as Array<[number, string]> }
    const changed = new Set<number>()
    // A style node can be listed after its own text children; register it first.
    for (const add of data.adds) {
      if (add.node.type === ELEMENT && (add.node.tagName === 'style' || isStylesheetLink(add.node)) && !styleTexts.has(add.node.id)) {
        styleTexts.set(add.node.id, new Map())
      }
    }
    const adds = data.adds.map(add => {
      const parentStyle = styleTexts.has(add.parentId) ? add.parentId : undefined
      if (parentStyle !== undefined) changed.add(parentStyle)
      return { ...add, node: strip(add.node, ops, parentStyle) }
    })
    const texts = data.texts.filter(text => {
      const styleId = textParent.get(text.id)
      if (styleId === undefined) return true
      styleTexts.get(styleId)?.set(text.id, text.value ?? '')
      changed.add(styleId)
      return false
    })
    const attributes = data.attributes.flatMap(mutation => {
      const { style, _cssText, ...rest } = mutation.attributes
      if (typeof _cssText === 'string' && styleTexts.has(mutation.id)) {
        styleTexts.set(mutation.id, new Map([[-mutation.id, _cssText]]))
        changed.add(mutation.id)
      }
      if (typeof style === 'string') ops.inline.push([mutation.id, style])
      // Object-form style diffs go through style.setProperty and null removes the attribute; both are CSP-safe.
      const kept = typeof style === 'string' ? rest : { ...rest, ...(style === undefined ? {} : { style }) }
      if (typeof _cssText === 'string' && !styleTexts.has(mutation.id)) kept._cssText = _cssText
      return Object.keys(kept).length ? [{ ...mutation, attributes: kept }] : []
    })
    for (const id of changed) ops.css.push([id, cleanCss(cssOf(id)), styleMedia.get(id) ?? ''])
    // One op per style node, with its final CSS for this event.
    ops.css = [...new Map(ops.css.map(op => [op[0], op])).values()]
    const out = { ...event, data: { ...data, adds, texts, attributes } } as CssomEvent
    if (ops.css.length || ops.inline.length) out.cssom = ops
    return out
  })
}

// ── Runtime ──

type StyleRoot = Document | ShadowRoot
type RuleData = {
  source: number
  id?: number
  adds?: Array<{ rule: string; index?: number | number[] }>
  removes?: Array<{ index: number | number[] }>
  replace?: string
  replaceSync?: string
  index?: number[]
  set?: { property: string; value: string | null; priority?: string }
  remove?: { property: string }
}

/** rrweb's own replay rules (blocked elements, paused animations), normally injected as an inline <style>. */
export const REPLAYER_RULES = [
  '.rr-block { background: currentColor }',
  'noscript { display: none !important; }',
  'html.rrweb-paused *, html.rrweb-paused *:before, html.rrweb-paused *:after { animation-play-state: paused !important; }',
]

function nestedRules(sheet: CSSStyleSheet, path: number[]): { list: CSSRuleList | null; parent: CSSStyleSheet | CSSGroupingRule | null } {
  let parent: CSSStyleSheet | CSSGroupingRule = sheet
  for (const index of path) {
    const rule = parent.cssRules[index] as CSSGroupingRule | undefined
    if (!rule?.cssRules) return { list: null, parent: null }
    parent = rule
  }
  return { list: parent.cssRules, parent }
}

/** Mirror of rrweb's StyleSheetRule/StyleDeclaration handling, against our constructed sheet. */
function applyRuleData(sheet: CSSStyleSheet, data: RuleData) {
  if (data.source === STYLE_SHEET_RULE) {
    for (const { rule, index } of data.adds ?? []) {
      try {
        if (Array.isArray(index)) nestedRules(sheet, index.slice(0, -1)).parent?.insertRule(rule, index[index.length - 1])
        else sheet.insertRule(rule, index === undefined ? undefined : Math.min(index, sheet.cssRules.length))
      } catch { /* a rule the browser rejects is skipped, as in the recording */ }
    }
    for (const { index } of data.removes ?? []) {
      try {
        if (Array.isArray(index)) nestedRules(sheet, index.slice(0, -1)).parent?.deleteRule(index[index.length - 1] ?? 0)
        else sheet.deleteRule(index)
      } catch { /* already gone */ }
    }
    const text = data.replaceSync ?? data.replace
    if (typeof text === 'string') try { sheet.replaceSync(cleanCss(text)) } catch { /* keep previous rules */ }
  } else if (data.index) {
    const { list } = nestedRules(sheet, data.index.slice(0, -1))
    const rule = list?.[data.index[data.index.length - 1]!] as CSSStyleRule | undefined
    if (data.set) rule?.style?.setProperty(data.set.property, data.set.value, data.set.priority)
    if (data.remove) rule?.style?.removeProperty(data.remove.property)
  }
}

/**
 * Applies the styles `extractStyles` took out of a recording, as an rrweb
 * replay plugin. Stylesheets are adopted in document order per document or
 * shadow root, ahead of any sheets rrweb adopted for the recording itself.
 */
export class CssomStyles {
  private css = new Map<number, { text: string; media: string }>()
  private sheets = new Map<number, { sheet: CSSStyleSheet; doc: Document }>()
  private replayerSheets = new Map<Document, CSSStyleSheet>()
  private ours = new WeakSet<CSSStyleSheet>()
  private roots = new Set<StyleRoot>()
  private mirror: { getNode(id: number): Node | null } | null = null
  private pending = false

  readonly plugin: ReplayPlugin = {
    handler: (event, isSync, { replayer }) => {
      this.mirror = replayer.getMirror()
      const ops = (event as CssomEvent).cssom
      let touched = false
      if (ops?.reset) {
        this.css.clear()
        this.sheets.clear()
        touched = true
      }
      for (const [id, text, media] of ops?.css ?? []) {
        this.css.set(id, { text, media })
        this.sheets.delete(id)
        touched = true
      }
      for (const [id, value] of ops?.inline ?? []) {
        const node = this.mirror.getNode(id) as (Node & { style?: CSSStyleDeclaration }) | null
        if (node?.style) node.style.cssText = value
      }
      const data = event.data as RuleData & { adds?: unknown[]; removes?: unknown[] }
      if (event.type === INCREMENTAL) {
        if ((data.source === STYLE_SHEET_RULE || data.source === STYLE_DECLARATION) && data.id && this.css.has(data.id)) {
          const node = this.mirror.getNode(data.id)
          const entry = node && this.sheetFor(data.id, node)
          if (entry) applyRuleData(entry.sheet, data)
          touched = true
        }
        // Moving or removing nodes can reorder or detach style nodes.
        if (data.source === MUTATION && this.css.size && (data.adds?.length || data.removes?.length)) touched = true
      }
      if (!touched) return
      if (isSync) this.pending = true
      else this.sync()
    },
  }

  /** Run after rrweb finishes a fast-forward (its `flush` event). */
  flush() {
    if (this.pending) this.sync()
  }

  /** Stand-in for rrweb's `insertStyleRules`, which would add an inline <style>. */
  adoptReplayerRules(doc: Document) {
    if (!this.replayerSheets.has(doc) && doc.defaultView) {
      const sheet = new doc.defaultView.CSSStyleSheet()
      sheet.replaceSync(REPLAYER_RULES.join('\n'))
      this.ours.add(sheet)
      this.replayerSheets.set(doc, sheet)
    }
    this.sync()
  }

  private sheetFor(id: number, node: Node) {
    const doc = node.ownerDocument ?? (node as Document)
    const cached = this.sheets.get(id)
    if (cached?.doc === doc) return cached
    const source = this.css.get(id)
    if (!source || !doc.defaultView) return null
    const sheet = new doc.defaultView.CSSStyleSheet({ media: source.media || undefined })
    try { sheet.replaceSync(source.text) } catch { /* leave the sheet empty */ }
    this.ours.add(sheet)
    const entry = { sheet, doc }
    this.sheets.set(id, entry)
    return entry
  }

  sync() {
    this.pending = false
    if (!this.mirror) return
    const byRoot = new Map<StyleRoot, Array<{ node: Node; sheet: CSSStyleSheet }>>()
    for (const id of this.css.keys()) {
      const node = this.mirror.getNode(id)
      if (!node?.isConnected) continue
      const entry = this.sheetFor(id, node)
      if (!entry) continue
      const root = node.getRootNode() as StyleRoot
      byRoot.set(root, [...(byRoot.get(root) ?? []), { node, sheet: entry.sheet }])
    }
    for (const doc of this.replayerSheets.keys()) if (!byRoot.has(doc)) byRoot.set(doc, [])
    for (const root of new Set([...this.roots, ...byRoot.keys()])) {
      const entries = (byRoot.get(root) ?? []).sort((a, b) => a.node.compareDocumentPosition(b.node) & 4 ? -1 : 1)
      const base = root.nodeType === 9 ? this.replayerSheets.get(root as Document) : undefined
      try {
        const next = [
          ...(base ? [base] : []),
          ...entries.map(entry => entry.sheet),
          ...root.adoptedStyleSheets.filter(sheet => !this.ours.has(sheet)),
        ]
        // Reassigning an equal list still invalidates styles; skip it on every unrelated mutation.
        const current = root.adoptedStyleSheets
        if (next.length !== current.length || next.some((sheet, i) => sheet !== current[i])) root.adoptedStyleSheets = next
      } catch { /* the root's document went away during a rebuild */ }
    }
    this.roots = new Set(byRoot.keys())
  }
}
