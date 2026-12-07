import React from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@aws-amplify/ui-react";
import { FaceLivenessDetectorCore } from "@aws-amplify/ui-react-liveness";
import "@aws-amplify/ui-react-liveness/styles.css";

/** Localización de la captura oficial sin modificar el desafío, su evaluación ni las advertencias biométricas. */
const displayText = {
    cameraMinSpecificationsHeadingText: "Tu cámara no cumple las especificaciones mínimas",
    cameraMinSpecificationsMessageText: "La cámara debe admitir una resolución de al menos 320 por 240 y 15 imágenes por segundo.",
    cameraNotFoundHeadingText: "La cámara no está disponible",
    cameraNotFoundMessageText: "Comprueba que haya una cámara conectada, permite su acceso y cierra otras aplicaciones que puedan estar utilizándola.",
    a11yVideoLabelText: "Cámara para la prueba de vida",
    cancelLivenessCheckText: "Cancelar prueba de vida",
    goodFitCaptionText: "Posición correcta",
    goodFitAltText: "Ilustración de una cara correctamente situada dentro del óvalo.",
    hintCenterFaceText: "Centra tu rostro",
    hintCenterFaceInstructionText: "Sitúa la cámara en el centro superior de la pantalla y centra tu rostro. Acércate al óvalo cuando se indique y permanece inmóvil hasta completar la prueba.",
    hintFaceOffCenterText: "Tu rostro no está dentro del óvalo. Céntralo frente a la cámara.",
    hintMoveFaceFrontOfCameraText: "Colócate frente a la cámara",
    hintTooManyFacesText: "Solo debe haber un rostro frente a la cámara",
    hintFaceDetectedText: "Rostro detectado",
    hintCanNotIdentifyText: "Colócate frente a la cámara",
    hintTooCloseText: "Aléjate un poco",
    hintTooFarText: "Acércate un poco",
    hintConnectingText: "Conectando...",
    hintVerifyingText: "Verificando...",
    hintCheckCompleteText: "Captura completa",
    hintIlluminationTooBrightText: "Busca un lugar con menos luz",
    hintIlluminationTooDarkText: "Busca un lugar con más luz",
    hintIlluminationNormalText: "Iluminación adecuada",
    hintHoldFaceForFreshnessText: "Permanece inmóvil",
    hintMatchIndicatorText: "50 % completado. Continúa acercándote.",
    photosensitivityWarningBodyText: "Esta prueba muestra destellos de colores. Toma precauciones si tienes fotosensibilidad.",
    photosensitivityWarningHeadingText: "Advertencia de fotosensibilidad",
    photosensitivityWarningInfoText: "Algunas personas pueden sufrir convulsiones epilépticas ante destellos de colores. Toma precauciones si tú o alguien de tu familia tiene una afección epiléptica.",
    photosensitivityWarningLabelText: "Más información sobre fotosensibilidad",
    photosensitivyWarningBodyText: "Esta prueba muestra destellos de colores. Toma precauciones si tienes fotosensibilidad.",
    photosensitivyWarningHeadingText: "Advertencia de fotosensibilidad",
    photosensitivyWarningInfoText: "Algunas personas pueden sufrir convulsiones epilépticas ante destellos de colores. Toma precauciones si tú o alguien de tu familia tiene una afección epiléptica.",
    photosensitivyWarningLabelText: "Más información sobre fotosensibilidad",
    retryCameraPermissionsText: "Comprobar cámara",
    recordingIndicatorText: "Grabando",
    startScreenBeginCheckText: "Iniciar prueba de vida",
    tooFarCaptionText: "Demasiado lejos",
    tooFarAltText: "Ilustración de una cara demasiado alejada del borde del óvalo.",
    waitingCameraPermissionText: "Estamos esperando que autorices el acceso a la cámara.",
    errorLabelText: "Error",
    connectionTimeoutHeaderText: "Tiempo de conexión agotado",
    connectionTimeoutMessageText: "La conexión tardó demasiado.",
    timeoutHeaderText: "Tiempo agotado",
    timeoutMessageText: "No se completó la captura dentro del tiempo disponible.",
    faceDistanceHeaderText: "Movimiento hacia adelante detectado",
    faceDistanceMessageText: "Evita acercarte mientras se conecta la cámara.",
    multipleFacesHeaderText: "Se detectaron varios rostros",
    multipleFacesMessageText: "Solo debe haber un rostro frente a la cámara durante la conexión.",
    clientHeaderText: "No se pudo completar la captura",
    clientMessageText: "Ocurrió un problema en el dispositivo.",
    serverHeaderText: "Problema de comunicación",
    serverMessageText: "No se pudo completar la captura.",
    landscapeHeaderText: "Orientación horizontal no compatible",
    landscapeMessageText: "Gira tu dispositivo a la orientación vertical.",
    portraitMessageText: "Mantén tu dispositivo en orientación vertical hasta completar la prueba.",
    tryAgainText: "Consultar estado"
};

const inlineError = () => React.createElement("p", { role: "status" },
    "La captura necesita revisión. Consulta el estado de esta sesión.");

const capture = {
    mount(container, { sessionId, region, credentialProvider, onAnalysisComplete, onError, onUserCancel }) {
        const root = createRoot(container);
        root.render(React.createElement(
            ThemeProvider, { colorMode: "dark" },
            React.createElement(FaceLivenessDetectorCore, {
                sessionId,
                region,
                config: { credentialProvider },
                displayText,
                onAnalysisComplete: async () => { await onAnalysisComplete(); },
                onError: () => onError(),
                onUserCancel,
                components: { ErrorView: inlineError }
            })
        ));
        return () => root.unmount();
    }
};

// Solo se expone la función de montaje; la sesión y sus credenciales no se exponen como globales.
globalThis.PerfectFlowLivenessCapture = capture;
