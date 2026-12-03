const portalIdentity = { success: true, code: "ACCESS_GRANTED", data: { id: "demo-fixture", status: "approved" } };

export function serveDemoPortal(req, res) {
    if (req.url !== "/portal-api/me") return false;
    const approved = req.headers.cookie === "pf_docs_session=fixture.token";
    res.writeHead(approved ? 200 : 401, { "Content-Type": "application/json" });
    res.end(JSON.stringify(approved ? portalIdentity : { success: false }));
    return true;
}

export function demoFetch(url, options = {}, send = fetch) {
    const headers = new Headers(options.headers);
    headers.set("Cookie", "pf_demo_session=fixture.token");
    headers.set("X-Demo-Portal", "1");
    return send(url, { ...options, headers });
}

export const demoPortalResponse = () => Response.json(portalIdentity);
