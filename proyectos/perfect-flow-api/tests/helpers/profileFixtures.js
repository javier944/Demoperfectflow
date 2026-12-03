/** Contacto ficticio de las pruebas locales de registro. No se utiliza en producción. */
export const profileContactFixture = { phone: "+12025550123", email: "player@example.test" };
export const withProfileContactFixture = (path, body) => ["/api/v1/accounts/profile", "/api/v1/rfc/profile"].includes(path) && body && typeof body === "object" && !Array.isArray(body) ?
    { ...body, phone: body.phone ?? profileContactFixture.phone, email: body.email ?? profileContactFixture.email } : body;