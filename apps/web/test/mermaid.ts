import { mock } from "bun:test"

/**
 * Mermaid lays diagrams out with browser geometry happy-dom does not have, so every component test
 * gets a stand-in that records its configuration and returns hostile SVG: what is tested is that
 * diagrams load on demand, are configured strictly and that whatever SVG comes back is sanitised.
 * The real library, and the `<style>` and `<script>` elements happy-dom cannot parse inside SVG,
 * are covered by the e2e suite.
 */
export const configs: Array<Record<string, unknown>> = []
const hostileSvg = (
  id: string,
  label: string,
) => `<svg id="${id}" xmlns="http://www.w3.org/2000/svg">
<foreignObject><div xmlns="http://www.w3.org/1999/xhtml" onclick="alert(1)">html label</div></foreignObject>
<a href="javascript:alert(1)"><text>link</text></a>
<image href="https://evil.example/i.png"/>
<use href="https://evil.example/sprite.svg#x"/>
<g class="node" onload="alert(1)" style="fill: url('https://evil.example/s.png')"><text>${label}</text></g>
<path marker-end="url(#arrow)" style="stroke: red; fill: url(#gradient)" d="M0 0"/>
</svg>`
mock.module("mermaid", () => ({
  default: {
    initialize: (config: Record<string, unknown>) => configs.push(config),
    render: async (id: string, source: string) => {
      if (source.includes("oops")) throw new Error("Parse error on line 2")
      return { svg: hostileSvg(id, source.split("\n")[1]?.trim() ?? "") }
    },
  },
}))

// happy-dom's `Node.prototype.nodeName` getter returns "" (subclasses define the real one), and
// DOMPurify reads names through it, which empties every SVG. Browsers return the element's name.
const baseNodeName = Object.getOwnPropertyDescriptor(Node.prototype, "nodeName")
Object.defineProperty(Node.prototype, "nodeName", {
  configurable: true,
  get(this: Node) {
    for (
      let proto: object | null = Object.getPrototypeOf(this);
      proto !== null && proto !== Node.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      const own = Object.getOwnPropertyDescriptor(proto, "nodeName")
      if (own?.get !== undefined) return own.get.call(this)
    }
    return baseNodeName?.get?.call(this)
  },
})
