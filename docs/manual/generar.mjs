/**
 * Genera el manual técnico de la Bitácora en DOCX y PDF.
 *
 *   cd docs/manual && npm install && npm run generar
 *
 * Lee los capítulos en Markdown de fuentes/ (son la versión que se edita) y deja:
 *   docx/  un .docx por capítulo (editables en Word, LibreOffice o Google Docs)
 *   pdf/   un .pdf por capítulo
 *   Manual técnico completo.docx / .pdf   todos los capítulos en un solo archivo
 *
 * Necesita Node y LibreOffice (soffice) instalados. Para corregir el manual se
 * edita el .md y se vuelve a generar; editar el .docx directamente también sirve,
 * pero ese cambio se pierde la próxima vez que se genere.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { marked } from "marked";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const FUENTES = path.join(AQUI, "fuentes");
const EMPRESA = "TACUBA DRY CLEAN S.A. DE C.V.";
const SISTEMA = "Bitácora de incidencias";

function git(...args) {
    try {
        return execFileSync("git", args, { cwd: AQUI, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
        return "";
    }
}

const version = git("describe", "--tags", "--match", "v[0-9]*") || git("rev-parse", "--short", "HEAD") || "sin versión";
const fecha = new Intl.DateTimeFormat("es-MX", { dateStyle: "long" }).format(new Date());

const CSS = `
body { font-family: "Liberation Sans", Arial, sans-serif; font-size: 10.5pt; line-height: 1.4; color: #1d1d1f; }
h1, h2, h3, h4 { font-family: "Liberation Sans", Arial, sans-serif; }
h1 { font-size: 22pt; color: #0b3d91; margin: 0 0 6pt; }
h2 { font-size: 15pt; color: #0b3d91; margin: 18pt 0 6pt; border-bottom: 1px solid #c9d4e8; padding-bottom: 2pt; }
h3 { font-size: 12pt; color: #1d1d1f; margin: 12pt 0 4pt; }
h4 { font-size: 10.5pt; margin: 10pt 0 2pt; }
p, li { margin: 3pt 0; }
code { font-family: "Liberation Mono", "Courier New", monospace; font-size: 9pt; color: #8a1538; }
pre { font-family: "Liberation Mono", "Courier New", monospace; font-size: 8.5pt; background: #f3f4f7; border: 1px solid #d9dce3; padding: 6pt; margin: 6pt 0; }
pre code { color: #1d1d1f; }
table { border-collapse: collapse; width: 100%; margin: 6pt 0; }
th { background: #e6ecf7; text-align: left; }
th, td { border: 1px solid #b9c3d6; padding: 3pt 5pt; vertical-align: top; font-size: 9.5pt; }
blockquote { border-left: 3px solid #0b3d91; margin: 6pt 0; padding: 2pt 8pt; color: #333; background: #f5f8fd; }
.portada { margin-bottom: 14pt; }
.portada .empresa { font-size: 10pt; color: #555; letter-spacing: 1px; }
.portada .datos { font-size: 9pt; color: #555; }
.indice { font-size: 9.5pt; margin: 8pt 0 12pt; }
`;

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// LibreOffice importa mejor los atributos de HTML clásico que el CSS: los bloques de
// código van en una tabla de una celda (sin renglones en blanco intercalados) y las
// tablas llevan sus bordes como atributos.
marked.use({
    renderer: {
        code({ text }) {
            const lineas = escape(text.replace(/\n+$/, "")).split("\n").map((l) => l.replace(/^ +| {2,}/g, (m) => "&nbsp;".repeat(m.length)) || "&nbsp;");
            return `<table border="1" cellpadding="6" cellspacing="0" width="100%" bgcolor="#f3f4f7" bordercolor="#d9dce3"><tr><td><font face="Liberation Mono" size="2">${lineas.join("<br>")}</font></td></tr></table>\n`;
        },
    },
});
const conBordes = (html) => html.replace(/<table>/g, '<table border="1" cellpadding="4" cellspacing="0" width="100%" bordercolor="#b9c3d6">');

/** Un capítulo: portada corta, índice de sus secciones y contenido. */
function capitulo(markdown, { salto = false } = {}) {
    const titulo = /^# (.+)$/m.exec(markdown)?.[1] ?? "Sin título";
    const cuerpo = markdown.replace(/^# .+$/m, "");
    const secciones = [...cuerpo.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    const indice = secciones.length
        ? `<p class="indice"><b>Contenido</b><br>${secciones.map((s, i) => `${i + 1}. ${escape(s.replace(/[`*]/g, ""))}`).join("<br>")}</p>`
        : "";
    return `
<div class="portada">
  <p class="empresa"${salto ? ' style="page-break-before: always"' : ""}>${EMPRESA} · ${SISTEMA}</p>
  <h1>${escape(titulo)}</h1>
  <div class="datos">Manual técnico · versión del sistema ${escape(version)} · ${fecha}</div>
</div>
${indice}
${conBordes(marked.parse(cuerpo))}`;
}

const pagina = (titulo, contenido) => `<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>${escape(titulo)}</title><style>${CSS}</style></head>
<body>${contenido}</body></html>`;

const archivos = fs.readdirSync(FUENTES).filter((f) => f.endsWith(".md")).sort();
if (!archivos.length) throw new Error(`No hay capítulos en ${FUENTES}`);

const temporal = fs.mkdtempSync(path.join(os.tmpdir(), "manual-bitacora-"));
const htmls = [];
const completos = [];
for (const archivo of archivos) {
    const markdown = fs.readFileSync(path.join(FUENTES, archivo), "utf8");
    const nombre = archivo.replace(/\.md$/, "");
    const html = path.join(temporal, `${nombre}.html`);
    fs.writeFileSync(html, pagina(nombre, capitulo(markdown)));
    htmls.push(html);
    completos.push(capitulo(markdown, { salto: completos.length > 0 }));
}
const completo = path.join(temporal, "Manual técnico completo.html");
fs.writeFileSync(completo, pagina("Manual técnico completo", completos.join("\n")));
htmls.push(completo);

function convertir(formato, filtro, destino) {
    fs.mkdirSync(destino, { recursive: true });
    execFileSync("soffice", ["--headless", "--infilter=HTML (StarWriter)", "--convert-to", `${formato}:${filtro}`, "--outdir", destino, ...htmls], {
        stdio: ["ignore", "ignore", "inherit"],
        // Un perfil propio: si LibreOffice está abierto, la conversión no choca con él.
        env: { ...process.env, HOME: temporal },
    });
}

convertir("docx", "MS Word 2007 XML", path.join(AQUI, "docx"));
convertir("pdf", "writer_pdf_Export", path.join(AQUI, "pdf"));
// El completo queda a la vista, fuera de las carpetas por capítulo.
for (const [carpeta, extension] of [["docx", "docx"], ["pdf", "pdf"]]) {
    fs.renameSync(path.join(AQUI, carpeta, `Manual técnico completo.${extension}`), path.join(AQUI, `Manual técnico completo.${extension}`));
}
fs.rmSync(temporal, { recursive: true, force: true });
console.log(`Listo: ${archivos.length} capítulos (versión ${version}) en docx/, pdf/ y "Manual técnico completo".`);
