const identities = new Map();

/** Obtiene la identidad de infraestructura para leer la sesión en un portal privado. */
export async function cloudRunHeaders(target, configuredAudience) {
    if (target.protocol !== "https:") return {};
    const automatic = process.env.K_SERVICE && target.hostname.endsWith(".run.app");
    const audience = configuredAudience?.trim() || (automatic
        ? "https://" + target.hostname.replace(/^.+?---/, "") : "");
    if (!audience) return {};

    const cached = identities.get(audience);
    if (cached && cached.expiresAt > Date.now() + 60_000) {
        return { "X-Serverless-Authorization": "Bearer " + cached.token };
    }

    const metadata = new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
    metadata.searchParams.set("audience", audience);
    const response = await fetch(metadata, {
        headers: { "Metadata-Flavor": "Google" },
        redirect: "error",
        signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error("CLOUD_RUN_IDENTITY_UNAVAILABLE");

    const token = (await response.text()).trim();
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) throw new Error("CLOUD_RUN_IDENTITY_UNAVAILABLE");
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    const expiresAt = claims.exp * 1000;
    if (claims.aud !== audience || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
        throw new Error("CLOUD_RUN_IDENTITY_UNAVAILABLE");
    }
    identities.set(audience, { token, expiresAt });
    return { "X-Serverless-Authorization": "Bearer " + token };
}
