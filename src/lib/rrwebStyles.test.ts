import { describe, expect, it } from 'vitest'
import type { eventWithTime } from 'rrweb'
import { cleanCss, extractStyles } from './rrwebStyles'

const el = (id: number, tagName: string, attributes: Record<string, unknown> = {}, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes })
const text = (id: number, textContent: string) => ({ type: 3, id, textContent })

function snapshot(): eventWithTime {
  return {
    type: 2,
    timestamp: 1,
    data: {
      initialOffset: { left: 0, top: 0 },
      node: {
        type: 0, id: 1, childNodes: [
          el(2, 'html', {}, [
            el(3, 'head', {}, [
              el(4, 'style', { media: 'screen' }, [{ ...text(5, 'p { color: red }'), isStyle: true }]),
              el(6, 'link', { rel: 'stylesheet', href: 'https://cdn.example.com/a.css', _cssText: 'a { color: blue }/* rr_split */' }),
              el(7, 'link', { rel: 'stylesheet', href: 'https://fonts.example.com/f.css' }),
              el(8, 'style', { _cssText: '@import url(x.css); h1 { margin: 0 }/* rr_split */h2 { margin: 1px }' }, [text(9, ''), text(10, '')]),
            ]),
            el(11, 'body', { style: 'margin: 7px', class: 'page' }, [
              el(12, 'div', { style: 'color: green', rr_width: '40px', rr_height: '10px' }),
              text(13, 'Cart'),
            ]),
          ]),
        ],
      },
    },
  } as unknown as eventWithTime
}

function mutation(data: Record<string, unknown>, timestamp = 2): eventWithTime {
  return { type: 3, timestamp, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } } as unknown as eventWithTime
}

/** Every serialized element in a node tree. */
function elements(node: { tagName?: string; attributes?: Record<string, unknown>; childNodes?: unknown[] }): Array<{ tagName?: string; attributes?: Record<string, unknown> }> {
  return [node, ...((node.childNodes ?? []) as typeof node[]).flatMap(elements)].filter(n => n.tagName)
}

describe('extractStyles', () => {
  it('takes CSS and style attributes out of a full snapshot', () => {
    const input = snapshot()
    const before = JSON.stringify(input)
    const [out] = extractStyles([input])
    expect(JSON.stringify(input)).toBe(before)

    expect(out!.cssom).toEqual({
      reset: true,
      css: [
        [4, 'p { color: red }', 'screen'],
        [6, 'a { color: blue }', ''],
        [7, '', ''],
        [8, ' h1 { margin: 0 }h2 { margin: 1px }', ''],
      ],
      inline: [[11, 'margin: 7px'], [12, 'color: green;width:40px;height:10px']],
    })
    const tree = elements((out!.data as { node: never }).node)
    expect(tree.map(n => n.tagName)).toEqual(['html', 'head', 'template', 'template', 'template', 'template', 'body', 'div'])
    expect(tree.some(n => n.attributes && ('style' in n.attributes || '_cssText' in n.attributes))).toBe(false)
    expect(tree.find(n => n.tagName === 'body')!.attributes).toEqual({ class: 'page' })
    expect(JSON.stringify(out!.data)).not.toMatch(/color: red|a \{ color|margin: 7px/)
  })

  it('rebuilds CSS when a mutation adds or edits style text, and moves string style attributes', () => {
    const events = extractStyles([
      snapshot(),
      mutation({
        adds: [
          { parentId: 20, nextId: null, node: text(21, '.added { top: 1px }') },
          { parentId: 3, nextId: null, node: el(20, 'style') },
          { parentId: 11, nextId: null, node: el(22, 'span', { style: 'display: none' }) },
        ],
        texts: [{ id: 5, value: 'p { color: purple }' }, { id: 13, value: 'Basket' }],
        attributes: [
          { id: 12, attributes: { style: 'color: orange' } },
          { id: 11, attributes: { style: { margin: '1px', padding: false } } },
          { id: 22, attributes: { style: null, title: 'x' } },
          { id: 6, attributes: { _cssText: 'a { color: teal }' } },
        ],
      }),
      mutation({ texts: [{ id: 21, value: '.added { top: 2px }' }] }, 3),
    ])

    const data = events[1]!.data as { adds: Array<{ node: { tagName?: string; textContent?: string; attributes?: object } }>; texts: unknown[]; attributes: unknown[] }
    expect(data.adds.map(add => add.node.tagName ?? add.node.textContent)).toEqual(['', 'template', 'span'])
    expect(data.adds[2]!.node.attributes).toEqual({})
    expect(data.texts).toEqual([{ id: 13, value: 'Basket' }])
    expect(data.attributes).toEqual([
      { id: 11, attributes: { style: { margin: '1px', padding: false } } },
      { id: 22, attributes: { style: null, title: 'x' } },
    ])
    expect(events[1]!.cssom).toEqual({
      css: [
        [20, '.added { top: 1px }', ''],
        [4, 'p { color: purple }', 'screen'],
        [6, 'a { color: teal }', ''],
      ],
      inline: [[22, 'display: none'], [12, 'color: orange']],
    })
    expect(events[2]!.cssom).toEqual({ css: [[20, '.added { top: 2px }', '']], inline: [] })
    expect((events[2]!.data as { texts: unknown[] }).texts).toEqual([])
  })

  it('leaves events without styles alone and starts over at the next full snapshot', () => {
    const click = { type: 3, timestamp: 5, data: { source: 2, type: 2, id: 11 } } as unknown as eventWithTime
    const plain = mutation({ texts: [{ id: 13, value: 'x' }] })
    const [, sameClick, samePlain, second, after] = extractStyles([snapshot(), click, plain, snapshot(), mutation({ texts: [{ id: 99, value: 'y' }] })])
    expect(sameClick).toBe(click)
    expect(samePlain!.cssom).toBeUndefined()
    expect(second!.cssom?.reset).toBe(true)
    expect(after!.cssom).toBeUndefined()
  })

  it('cleans CSS for constructed stylesheets', () => {
    expect(cleanCss('@import url("a.css") screen;a{b:c}/* rr_split */d{e:f}')).toBe('a{b:c}d{e:f}')
  })
})
