/** Los canales autenticados usan HTTPS fuera de la propia máquina. */
export const validateServiceUrl = (value, variable) => {
    const message = `${variable} debe usar una URL HTTPS o una dirección HTTP local.`;
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error(message);
    }
    const localHttp = url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash ||
        (url.protocol !== "https:" && !localHttp)) {
        throw new Error(message);
    }
};
