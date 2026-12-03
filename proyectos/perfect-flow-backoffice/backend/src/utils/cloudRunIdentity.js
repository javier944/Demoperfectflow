/** Agrega identidad de Google cuando el destino del backend es un servicio de Cloud Run. */
export const getCloudRunHeaders = async (baseUrl) => {
    if (!process.env.K_SERVICE) return {};

    const destination = new URL(baseUrl);
    if (destination.protocol !== "https:" || !destination.hostname.endsWith(".run.app")) return {};

    const identityUrl = new URL(
        "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity",
    );
    const hostname = destination.hostname.replace(/^.+?---/, "");
    identityUrl.searchParams.set("audience", `https://${hostname}`);
    const response = await fetch(identityUrl, {
        headers: { "Metadata-Flavor": "Google" },
        redirect: "error",
        signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) throw new Error("Cloud Run rechazó la solicitud de identidad.");

    const token = (await response.text()).trim();
    if (!token) throw new Error("Cloud Run devolvió un token de identidad vacío.");
    return { "X-Serverless-Authorization": `Bearer ${token}` };
};
