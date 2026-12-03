import test from "node:test";
import assert from "node:assert/strict";
import PldCustomersView from "../src/application/PldCustomersView.js";

class Node {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.value = ""; }
    set textContent(text) { this.text = text; this.children = []; }
    get textContent() { return (this.text || "") + this.children.map(child => child.textContent).join(" "); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, value) { this[key] = value; }
}
test("Clientes verificados y no verificados consultan estados separados y abren el expediente", async () => {
    const previous = globalThis.document;
    globalThis.document = { createElement: tag => new Node(tag) };
    const calls = [], opened = [];
    const rows = [{ websiteUsernameId: "verified-player", identityVerified: true }, { websiteUsernameId: "new-player", identityVerified: false }];
    try {
        const view = new PldCustomersView({ request: async path => {
            const query = new URL(path, "http://fixture.test").searchParams;
            calls.push(Object.fromEntries(query));
            const selected = query.get("identityStatus") === "all" ? rows : rows.filter(row => row.identityVerified === (query.get("identityStatus") === "verified"));
            return { rows: selected, total: selected.length, limit: 30 };
        }, onSelect: id => opened.push(id) });
        await view.render(new Node("section"));
        assert.equal(view.list.children.length, 2);
        await view.buttons[1].button.onclick();
        assert.equal(calls.at(-1).identityStatus, "verified");
        assert.equal(view.buttons[1].button.attributes["aria-pressed"], "true");
        assert.match(view.list.textContent, /verified-player.*Identidad validada/);
        view.list.children[0].onclick();
        await view.buttons[2].button.onclick();
        assert.equal(calls.at(-1).identityStatus, "unverified");
        assert.equal(view.buttons[1].button.attributes["aria-pressed"], "false");
        assert.match(view.list.textContent, /new-player.*No verificada/);
        view.list.children[0].onclick();
        assert.deepEqual(opened, ["verified-player", "new-player"]);
        assert.ok(view.next.disabled && view.previous.disabled);
    } finally { globalThis.document = previous; }
});
