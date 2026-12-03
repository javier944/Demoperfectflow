import "dotenv/config";
export const PORT = Number(process.env.PORT) || 3001;
export const MONGODB_URI = process.env.LANDING_MONGO_URI || process.env.MONGODB_URI || "";
export const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:8080";

// Archivos que publica Webpack. La documentación conserva su comprobación de sesión.
export const protectedFiles = new Set(["documentation.html", "documentation.js", "documentation.css"]);
const publicPages = new Set(["/", "/index.html", "/portal.html", "/signup.html", "/leads.html", "/withdrawal-preview.html"]);
const publicBundles = /^\/(?:main|leads|portal|signup|withdrawalPreview)\.(?:js|css|js\.LICENSE\.txt)$/;
const publicAssets = /^\/(?:favicon\.png|[a-f0-9]{20}\.(?:png|svg|jpe?g|gif|webp|mp4|webm|woff2?|eot|ttf|otf))$/;

export const isPublicFile = pathname => publicPages.has(pathname) || publicBundles.test(pathname) || publicAssets.test(pathname);
