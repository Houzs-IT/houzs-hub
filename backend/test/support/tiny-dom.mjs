// The few DOM calls React needs to run a real page in a test, effects included. Install before react-dom loads.
export function installTinyDom() {
  const windowListeners = new Map();
  const ignore = () => {};
  class TinyNode {
    childNodes = [];
    parentNode = null;
    nodeValue = null;
    constructor(nodeType, nodeName) {
      this.nodeType = nodeType;
      this.nodeName = nodeName;
    }
    get firstChild() { return this.childNodes[0] ?? null; }
    appendChild(child) { return this.insertBefore(child, null); }
    insertBefore(child, before) {
      child.parentNode?.removeChild(child);
      this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, child);
      child.parentNode = this;
      return child;
    }
    removeChild(child) {
      this.childNodes.splice(this.childNodes.indexOf(child), 1);
      child.parentNode = null;
      return child;
    }
    contains(node) { return node === this || this.childNodes.some((child) => child.contains(node)); }
    get textContent() { return this.nodeType === 1 || this.nodeType === 9 ? this.childNodes.map((child) => child.textContent).join("") : String(this.nodeValue); }
    set textContent(text) {
      this.childNodes = [];
      if (text !== "") this.appendChild(document.createTextNode(text));
    }
    addEventListener() {}
    removeEventListener() {}
  }
  class TinyElement extends TinyNode {
    attributes = {};
    style = { setProperty: ignore };
    namespaceURI = "http://www.w3.org/1999/xhtml";
    value = "";
    constructor(tagName) {
      super(1, tagName.toUpperCase());
      this.ownerDocument = document;
    }
    get tagName() { return this.nodeName; }
    get options() { return this.childNodes.filter((child) => child.nodeName === "OPTION"); }
    setAttribute(name, text) { this.attributes[name] = String(text); }
    removeAttribute(name) { delete this.attributes[name]; }
    setAttributeNS(_namespace, name, text) { this.setAttribute(name, text); }
    focus() {}
  }
  const document = new TinyNode(9, "#document");
  const makeText = (nodeType, nodeName, nodeValue) => Object.assign(new TinyNode(nodeType, nodeName), { nodeValue, ownerDocument: document });
  document.createElement = (tagName) => new TinyElement(tagName);
  document.createElementNS = (_namespace, tagName) => new TinyElement(tagName);
  document.createTextNode = (text) => makeText(3, "#text", text);
  document.createComment = (text) => makeText(8, "#comment", text);
  document.documentElement = document.appendChild(new TinyElement("html"));
  document.body = document.documentElement.appendChild(new TinyElement("body"));
  document.activeElement = document.body;
  // React's act opens a channel for one message and never closes it, which would keep the test process running.
  const { MessageChannel: NodeMessageChannel } = globalThis;
  Object.assign(globalThis, {
    MessageChannel: class extends NodeMessageChannel {
      constructor() {
        super();
        this.port1.once("message", () => this.port1.close());
      }
    },
    window: globalThis,
    document,
    HTMLIFrameElement: class {},
    IS_REACT_ACT_ENVIRONMENT: true,
    addEventListener: (name, listener) => windowListeners.set(name, listener),
    removeEventListener: (name) => windowListeners.delete(name),
    matchMedia: () => ({ matches: false, addEventListener: ignore, removeEventListener: ignore }),
  });
  return { fireOnWindow: (name) => windowListeners.get(name)?.() };
}
