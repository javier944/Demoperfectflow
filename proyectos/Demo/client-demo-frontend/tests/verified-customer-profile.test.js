import test from "node:test";
import assert from "node:assert/strict";
import VerifiedCustomerProfile from "../src/components/VerifiedCustomerProfile.js";

function setup() {
    const nodes = new Map();
    const root = { querySelector(selector) {
        if (!nodes.has(selector)) nodes.set(selector, { textContent: "", dataset: {} });
        return nodes.get(selector);
    } };
    return new VerifiedCustomerProfile(root);
}

test("only the verified name and user ID are displayed", () => {
    const profile = setup();
    profile.render({ alreadyVerified: true, websiteUsernameId: "player1", customerName: "ANA MARIA GARCIA" }, "player1", "ready");
    assert.equal(profile.name.textContent, "ANA MARIA GARCIA");
    assert.equal(profile.user.textContent, "ID del usuario: player1");
    assert.equal(profile.avatar.textContent, "AM");
    assert.equal(profile.badge.dataset.profileState, "verified");
});

test("pending, stale and unavailable profiles never expose a configured name", () => {
    const profile = setup();
    profile.render({ alreadyVerified: true, websiteUsernameId: "player1", customerName: "ANA MARIA GARCIA" }, "player1", "ready");
    profile.render(null, "player2", "loading");
    assert.equal(profile.name.dataset.profileState, "loading");
    assert.equal(profile.avatar.textContent, "PF");
    profile.render({ alreadyVerified: true, websiteUsernameId: "player1", customerName: "ANA MARIA GARCIA" }, "player2", "ready");
    assert.equal(profile.name.dataset.profileState, "pending");
    assert.doesNotMatch(profile.user.textContent, /player1/);
    profile.render({ alreadyVerified: false, websiteUsernameId: "player2", customerName: "Nombre capturado" }, "player2", "ready");
    assert.equal(profile.name.dataset.profileState, "pending");
    assert.notEqual(profile.name.textContent, "Nombre capturado");
    profile.render(null, "player2", "error");
    assert.equal(profile.name.textContent, "Perfil no disponible");
});
