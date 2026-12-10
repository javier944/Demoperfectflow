/** Contacto e IP ficticios de las pruebas locales. No se utilizan en producción. */
export const profileContactFixture = {
    phone: "+12025550123",
    email: "player@example.test",
    registrationIp: "198.51.100.10"
};

export const gameIpFixture = "198.51.100.20";

export const withProfileContactFixture = (path, body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return body;
    if (["/api/v1/accounts/profile", "/api/v1/rfc/profile"].includes(path)) {
        return {
            ...body,
            phone: body.phone ?? profileContactFixture.phone,
            email: body.email ?? profileContactFixture.email,
            registrationIp: body.registrationIp ?? profileContactFixture.registrationIp
        };
    }
    if (path === "/api/v1/deposits" || path === "/api/v1/withdrawals/session") {
        if (body.gameIp === undefined && body.clientIp === undefined) {
            return { ...body, gameIp: gameIpFixture };
        }
    }
    return body;
};
