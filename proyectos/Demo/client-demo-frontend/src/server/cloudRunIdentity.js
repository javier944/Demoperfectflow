const identities = new Map();

/** Obtiene la identidad de infraestructura para destinos privados de Cloud Run. */
export async function cloudRunHeaders(target, configuredAudience) {
    if (!process.env.K_SERVICE || target.protocol !== "https:") {
        return {};
    }

    // Las URLs con etiqueta usan como audiencia la URL principal del servicio.
    const serviceUrl = target.hostname.endsWith(".run.app") ? "https://" + target.hostname.replace(/^.+?---/, "") : "";
    const audience = configuredAudience?.trim() || serviceUrl;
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
