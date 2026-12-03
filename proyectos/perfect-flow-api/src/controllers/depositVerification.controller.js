/** Exportaciones compatibles del flujo bancario. Cada responsabilidad se implementa en su controlador. */
export { registerProfile, registerVerifiedAccount } from "./depositRegistration.controller.js";
export { startAccountValidation, getAccountValidation } from "./bankValidation.controller.js";
export { setVerificationDecision } from "./bankDecision.controller.js";
