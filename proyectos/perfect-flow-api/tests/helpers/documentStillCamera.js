/** Foto de tarjeta ficticia para comprobar portales sin identidad real ni llamadas externas. */
export function installSyntheticDocumentStill() {
    window.ImageCapture = class {
        async getPhotoCapabilities() {
            return { imageWidth: { min: 640, max: 1600 }, imageHeight: { min: 480, max: 1200 } };
        }

        async takePhoto() {
            window.fixtureNativePhotos = (window.fixtureNativePhotos || 0) + 1;
            this.shot = (this.shot || 0) + 1;
            const mode = window.fixtureCameraMode || "good";
            const card = document.createElement("canvas"), canvas = document.createElement("canvas");
            card.width = 1200; card.height = 756;
            canvas.width = 1600; canvas.height = 1200;
            let ctx = card.getContext("2d");
            ctx.fillStyle = "#e6e6e6";
            ctx.fillRect(0, 0, card.width, card.height);
            ctx.fillStyle = "#222222";
            if (mode === "generic") {
                ctx.font = "bold 42px sans-serif";
                ctx.fillText("TARJETA FICTICIA", 105, 92);
                ctx.font = "26px sans-serif";
                const lines = ["DOCUMENTO FICTICIO PARA PRUEBA", "MUESTRA SIN DATOS PERSONALES", "TEXTO IMPRESO DE REFERENCIA",
                    "PRUEBA DE LECTURA DOCUMENTAL", "CONTROL DE CALIDAD FOTOGRAFICA", "IMAGEN SINTETICA AUTORIZADA",
                    "REVISION LOCAL DE LEGIBILIDAD", "FORMATO CON LETRAS VISIBLES", "CONTRASTE Y DETALLE OPTICO",
                    "VERIFICACION DE TEXTO IMPRESO", "MATERIAL DE PRUEBA NUMERO 123", "FIN DEL DOCUMENTO FICTICIO"];
                for (let n = 0; n < lines.length; n++) {
                    ctx.fillText(lines[n], 360, 160 + 44 * n);
                    ctx.fillText("X X X X", 95, 160 + 44 * n);
                }
            } else {
                // Diseño sintético ficticio del frente con las cuatro señales esperadas (sin datos personales reales).
                ctx.font = "bold 36px sans-serif";
                ctx.fillText("INSTITUTO NACIONAL ELECTORAL", 100, 82);
                ctx.font = "bold 28px sans-serif";
                ctx.fillText("CREDENCIAL PARA VOTAR", 100, 128);
                ctx.font = "bold 28px sans-serif";
                ctx.fillText("NOMBRE", 355, 198);
                ctx.font = "28px sans-serif";
                ctx.fillText("PRUEBA FICTICIA DEMO", 355, 242);
                ctx.font = "26px sans-serif";
                ctx.fillText("DOMICILIO CALLE EJEMPLO 120", 355, 310);
                ctx.fillText("COLONIA CENTRO 06000 MEXICO", 355, 352);
                ctx.font = "bold 26px sans-serif";
                ctx.fillText("FECHA DE NACIMIENTO 15/01/1990", 355, 430);
                ctx.font = "bold 28px monospace";
                ctx.fillText("CURP LOPA900115MDFRZN09", 355, 505);
                ctx.font = "bold 28px sans-serif";
                ctx.fillText("VIGENCIA 2032", 355, 580);
                ctx.font = "24px sans-serif";
                ctx.fillText("SECCION 0123  REGISTRO 2022", 355, 646);
                ctx.fillText("MUESTRA SINTETICA SIN DATOS", 355, 696);
                for (let n = 0; n < 6; n++) ctx.fillText("X X X X", 95, 495 + 38 * n);
            }
            ctx.fillRect(75, 180, 210, 265);
            ctx.fillStyle = "#999";
            for (let i = 0; i < 16; i++) ctx.fillRect(85, 185 + i * 15, 180, 5);
            ctx = canvas.getContext("2d");
            ctx.fillStyle = "#434852";
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.translate(800, 600);
            ctx.rotate(0.055);
            // En modo normal la primera foto de cada ráfaga simula movimiento y las siguientes son nítidas.
            // En modo "blurry" todas las tomas de la ráfaga son claramente borrosas/ilegibles.
            if (mode === "blurry" || this.shot === 1) ctx.filter = mode === "blurry" ? "blur(18px)" : "blur(14px)";
            ctx.drawImage(card, -600, -378);
            ctx.filter = "none";
            const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.94));
            const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), byte => byte.toString(16).padStart(2, "0")).join("");
            const key = (mode === "blurry" || this.shot === 1) ? "fixtureBlurredPhotoHashes" : "fixtureSharpPhotoHashes";
            (window[key] ||= []).push(digest);
            return blob;
        }
    };
}
